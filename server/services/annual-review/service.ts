import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { requirePermission } from "@/server/auth/permissions";
import { isRowRestricted } from "@/server/auth/ownership";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { PAID_PAYMENT_STATUSES, getEffectivePaidByInvoiceIds } from "@/server/services/payment/allocation";
import { getOpenAgingExcludedIssues } from "@/server/services/invoice/data-quality";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import type { AnnualReviewData } from "@/lib/types/annual-review";
import {
  getAnnualReviewRange,
  isAnnualReviewYearAllowed
} from "@/lib/annual-review/campaign";
import {
  emptyAnnualAgingSummary,
  summarizeAnnualAgingRows,
  type AnnualAgingSummary
} from "@/server/services/statistics/annual-aging";
import {
  buildAnnualReviewCore,
  type AnnualReviewCoreData,
  type AnnualReviewCustomerMeta
} from "./metrics";

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 4;

const coreCache = new Map<string, { data: AnnualReviewCoreData; expiresAt: number }>();

export function _clearAnnualReviewCacheForTests(): void {
  coreCache.clear();
}

export function assertAnnualReviewDataYear(year: number, now: Date = new Date()): void {
  if (!isAnnualReviewYearAllowed(year, now)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅支持查看 2000 年以来已结束自然年的年度回顾", 400);
  }
}

async function loadCompanyYearEndAging(asOf: Date): Promise<AnnualAgingSummary> {
  const invoices = await prisma.invoice.findMany({
    where: { deletedAt: null, status: "ISSUED", actualIssueDate: { lte: asOf } },
    select: {
      id: true,
      customerId: true,
      customerName: true,
      amount: true,
      actualIssueDate: true,
      dueDate: true
    }
  });
  if (invoices.length === 0) return emptyAnnualAgingSummary();
  const ids = invoices.map((invoice) => invoice.id);
  const [dqMap, paidMap] = await Promise.all([
    getOpenAgingExcludedIssues(ids),
    getEffectivePaidByInvoiceIds(prisma, ids, { confirmedOrReceivedLte: asOf })
  ]);
  return summarizeAnnualAgingRows({ invoices, paidMap, dqMap, asOf });
}

async function computeCompanyCore(
  year: number,
  canSeeNamedRankings: boolean,
  now: Date
): Promise<AnnualReviewCoreData> {
  const { from, to, previousFrom, previousTo } = getAnnualReviewRange(year);
  const contractBase: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false
  };
  const invoiceBase: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] }
  };
  const paymentBase: Prisma.PaymentWhereInput = {
    deletedAt: null,
    status: { in: [...PAID_PAYMENT_STATUSES] }
  };

  const [
    contracts,
    invoices,
    payments,
    prevContractAgg,
    prevInvoiceAgg,
    prevPaymentAgg,
    preYearCustomers,
    prePreviousYearCustomers,
    dictionaries,
    aging
  ] = await Promise.all([
    prisma.contract.findMany({
      where: { ...contractBase, signDate: { gte: from, lte: to } },
      select: { customerId: true, serviceType: true, ownerUserId: true, signDate: true, totalAmount: true }
    }),
    prisma.invoice.findMany({
      where: { ...invoiceBase, actualIssueDate: { gte: from, lte: to } },
      select: { amount: true, actualIssueDate: true }
    }),
    prisma.payment.findMany({
      where: { ...paymentBase, receivedAt: { gte: from, lte: to } },
      select: { amount: true, receivedAt: true, method: true }
    }),
    prisma.contract.aggregate({
      where: { ...contractBase, signDate: { gte: previousFrom, lte: previousTo } },
      _sum: { totalAmount: true },
      _count: { _all: true }
    }),
    prisma.invoice.aggregate({
      where: { ...invoiceBase, actualIssueDate: { gte: previousFrom, lte: previousTo } },
      _sum: { amount: true },
      _count: { _all: true }
    }),
    prisma.payment.aggregate({
      where: { ...paymentBase, receivedAt: { gte: previousFrom, lte: previousTo } },
      _sum: { amount: true },
      _count: { _all: true }
    }),
    prisma.contract.findMany({
      where: { ...contractBase, signDate: { lt: from } },
      select: { customerId: true },
      distinct: ["customerId"]
    }),
    prisma.contract.findMany({
      where: { ...contractBase, signDate: { lt: previousFrom } },
      select: { customerId: true },
      distinct: ["customerId"]
    }),
    prisma.dictionary.findMany({
      where: { category: "SERVICE_TYPE" },
      select: { code: true, label: true }
    }),
    loadCompanyYearEndAging(to)
  ]);

  const customerIds = [...new Set(contracts.map((row) => row.customerId))];
  const ownerIds = [...new Set(contracts.map((row) => row.ownerUserId))];

  const customerMeta = new Map<string, AnnualReviewCustomerMeta>();
  const ownerNames = new Map<string, string>();
  if (customerIds.length > 0) {
    if (canSeeNamedRankings) {
      const rows = await prisma.customer.findMany({
        where: { id: { in: customerIds } },
        select: { id: true, city: true, district: true, name: true, shortName: true }
      });
      for (const row of rows) {
        customerMeta.set(row.id, { city: row.city, district: row.district, name: row.name, shortName: row.shortName });
      }
      if (ownerIds.length > 0) {
        const owners = await prisma.user.findMany({
          where: { id: { in: ownerIds } },
          select: { id: true, name: true }
        });
        for (const row of owners) ownerNames.set(row.id, row.name);
      }
    } else {
      const rows = await prisma.customer.findMany({
        where: { id: { in: customerIds } },
        select: { id: true, city: true, district: true }
      });
      for (const row of rows) {
        customerMeta.set(row.id, { city: row.city, district: row.district });
      }
    }
  }
  const serviceTypeLabels = new Map<string, string>(dictionaries.map((row) => [row.code, row.label]));

  return buildAnnualReviewCore({
    year,
    now,
    contracts,
    invoices,
    payments,
    previousTotals: {
      contractAmount: prevContractAgg._sum.totalAmount ?? 0,
      contractCount: prevContractAgg._count._all,
      invoiceAmount: prevInvoiceAgg._sum.amount ?? 0,
      invoiceCount: prevInvoiceAgg._count._all,
      paymentAmount: prevPaymentAgg._sum.amount ?? 0,
      paymentCount: prevPaymentAgg._count._all
    },
    preYearCustomerIds: preYearCustomers.map((row) => row.customerId),
    prePreviousYearCustomerIds: prePreviousYearCustomers.map((row) => row.customerId),
    serviceTypeLabels,
    customerMeta,
    ownerNames,
    includeRankings: canSeeNamedRankings,
    aging
  });
}

export async function getAnnualReviewData(
  user: SessionUser,
  year: number,
  now: Date = new Date()
): Promise<AnnualReviewData> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  assertAnnualReviewDataYear(year, now);
  const canSeeNamedRankings = !isRowRestricted(user);
  const cacheKey = `${year}:${canSeeNamedRankings ? "rank" : "agg"}`;
  const cached = coreCache.get(cacheKey);
  let core: AnnualReviewCoreData;
  if (cached && cached.expiresAt > now.getTime()) {
    core = cached.data;
    coreCache.delete(cacheKey);
    coreCache.set(cacheKey, cached);
  } else {
    if (cached) coreCache.delete(cacheKey);
    core = await computeCompanyCore(year, canSeeNamedRankings, now);
    while (coreCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = coreCache.keys().next().value;
      if (!oldestKey) break;
      coreCache.delete(oldestKey);
    }
    coreCache.set(cacheKey, { data: core, expiresAt: now.getTime() + CACHE_TTL_MS });
  }
  return {
    ...core,
    viewer: { name: user.name || user.employeeNo, canSeeNamedRankings }
  };
}
