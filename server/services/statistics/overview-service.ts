import { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import { ownerEq } from "@/server/auth/ownership";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import type { StatsOverviewData, StatsOverviewInput } from "@/lib/types/statistics-overview";
import { getCustomerDistribution, getReceivablePositionDetail } from "./index";
import { resolveStatsPeriod } from "./period";
import { contractSignWhere, getStatsScopeMeta, invoiceIssuedWhere, paymentReceivedWhere } from "./flow-queries";
import { aggregateOverview, type OverviewAggregateInput } from "./overview-analysis";
function toReceivables(position: Awaited<ReturnType<typeof getReceivablePositionDetail>>["position"], asOf: Date): StatsOverviewData["receivables"] {
  return {
    totalOpenAmount: position.totalOpenAmount,
    totalOpenCount: position.totalOpenCount,
    overdueAmount: position.overdueAmount,
    overdueRatio: position.overdueRatio,
    overdueInvoiceCount: position.overdueInvoiceCount,
    notDueAmount: position.notDueAmount,
    notDueInvoiceCount: position.notDueInvoiceCount,
    over90Amount: position.over90Amount,
    over90ShareOfOverdue: position.over90ShareOfOverdue,
    buckets: position.buckets,
    dataQualityExcludedAmount: position.dataQualityExcludedAmount,
    dataQualityExcludedInvoiceCount: position.dataQualityExcludedInvoiceCount,
    asOf: asOf.toISOString()
  };
}
/**
 * 采集统计分析总览基础数据（页面 API 与 Excel 导出共用同一份 base，保证屏幕、接口、导出数字完全一致）。
 * 全部查询常数次并发（2 波），无 N+1。
 */
export async function collectStatisticsOverviewBase(
  user: SessionUser,
  input: StatsOverviewInput = {},
  now: Date = new Date()
): Promise<OverviewAggregateInput> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  if (input.preset !== undefined && input.range !== undefined && input.preset !== input.range) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "preset 与 range 参数不能同时指定不同预设", 400);
  }
  const preset = input.preset ?? input.range;
  const resolved = resolveStatsPeriod({ range: preset, from: input.from, to: input.to }, now);
  const range = { from: resolved.from, to: resolved.to };
  const prevRange = { from: new Date(resolved.period.previousFrom), to: new Date(resolved.period.previousTo) };
  const [
    contracts,
    invoices,
    payments,
    prevC,
    prevI,
    prevP,
    receivableDetail,
    customerCounts,
    profileRaw,
    townRows
  ] = await Promise.all([
    prisma.contract.findMany({
      where: contractSignWhere(user, range),
      select: { id: true, customerId: true, signDate: true, totalAmount: true }
    }),
    prisma.invoice.findMany({
      where: invoiceIssuedWhere(user, range),
      select: { customerId: true, actualIssueDate: true, amount: true }
    }),
    prisma.payment.findMany({
      where: paymentReceivedWhere(user, range),
      select: { customerId: true, receivedAt: true, amount: true }
    }),
    prisma.contract.aggregate({ where: contractSignWhere(user, prevRange), _sum: { totalAmount: true }, _count: { _all: true } }),
    prisma.invoice.aggregate({ where: invoiceIssuedWhere(user, prevRange), _sum: { amount: true }, _count: { _all: true } }),
    prisma.payment.aggregate({ where: paymentReceivedWhere(user, prevRange), _sum: { amount: true }, _count: { _all: true } }),
    getReceivablePositionDetail(user, resolved.to),
    Promise.all([
      prisma.customer.count({ where: { deletedAt: null, ...ownerEq(user) } }),
      prisma.customer.count({
        where: { deletedAt: null, createdAt: { gte: range.from, lte: range.to }, ...ownerEq(user) }
      })
    ]),
    getCustomerDistribution(user),
    prisma.customer.groupBy({
      by: ["town"],
      where: { deletedAt: null, town: { not: null }, ...ownerEq(user) } as Prisma.CustomerWhereInput,
      _count: { _all: true }
    })
  ]);
  const customerIds = [...new Set([
    ...contracts.map((c) => c.customerId),
    ...invoices.map((i) => i.customerId),
    ...payments.map((p) => p.customerId)
  ])];
  const contractIds = contracts.map((c) => c.id);
  const [customerRows, cohortInvAgg, cohortPayAgg] = await Promise.all([
    customerIds.length > 0
      ? prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, name: true, code: true, district: true, town: true }
        })
      : Promise.resolve([]),
    contractIds.length > 0
      ? prisma.invoice.aggregate({
          where: {
            contractId: { in: contractIds },
            deletedAt: null,
            status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
            actualIssueDate: { lte: range.to }
          },
          _sum: { amount: true }
        })
      : Promise.resolve(null),
    contractIds.length > 0
      ? prisma.payment.aggregate({
          where: {
            contractId: { in: contractIds },
            deletedAt: null,
            status: { in: ["CONFIRMED", "RECONCILED"] },
            receivedAt: { lte: range.to }
          },
          _sum: { amount: true }
        })
      : Promise.resolve(null)
  ]);
  const customerInfo = new Map(customerRows.map((c) => [c.id, c]));
  const scopeMeta = getStatsScopeMeta(user);
  return {
    now,
    range,
    period: resolved.period,
    rows: { contracts, invoices, payments },
    previous: {
      contract: { sum: prevC._sum.totalAmount ?? 0, count: prevC._count._all },
      invoice: { sum: prevI._sum.amount ?? 0, count: prevI._count._all },
      payment: { sum: prevP._sum.amount ?? 0, count: prevP._count._all }
    },
    cohortTotals: {
      invoicedAmount: cohortInvAgg?._sum.amount ?? 0,
      paidAmount: cohortPayAgg?._sum.amount ?? 0
    },
    receivables: toReceivables(receivableDetail.position, resolved.to),
    customerTotal: customerCounts[0],
    newInRange: customerCounts[1],
    customerProfileRaw: profileRaw,
    townRaw: townRows.map((t) => ({ town: t.town, count: t._count._all })),
    customerInfo,
    scopeMeta
  };
}

export async function getStatisticsOverview(
  user: SessionUser,
  input: StatsOverviewInput = {},
  now: Date = new Date()
): Promise<StatsOverviewData> {
  const base = await collectStatisticsOverviewBase(user, input, now);
  return aggregateOverview(base);
}
