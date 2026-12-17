import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { resolveAnnualRange, type DateRange } from "@/lib/shared/date-range";
import { lookup, SERVICE_TYPE_MAP } from "@/lib/shared/enum-maps";
import { isRowRestricted, ownerEq } from "@/server/auth/ownership";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import { calcGrowthRate } from "@/lib/statistics/ui";
import type { AnnualSummaryData } from "@/lib/types/annual-summary";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { getAnnualDimensions } from "@/server/services/statistics/annual-dimensions";
import { getAnnualAgingAt, getOverview, getTimeSeries } from "@/server/services/statistics";

export function assertAnnualYear(year: number, now: Date = new Date()): void {
  if (!Number.isInteger(year) || year < 2000) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "年度必须是不早于 2000 的整数", 400);
  }
  if (year > now.getFullYear()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "年度不能超过当前年", 400);
  }
}

const HISTORICAL_NOTE = "本报告基于当前业务记录回算；合同状态、负责人、客户区域、红冲/退款及数据质量标记取当前值，不是历史快照。";

function dateFilter(range: DateRange): { gte?: Date; lte?: Date } {
  return {
    ...(range.from ? { gte: range.from } : {}),
    ...(range.to ? { lte: range.to } : {})
  };
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

export async function getAnnualSummary(
  user: SessionUser,
  year: number,
  now: Date = new Date()
): Promise<AnnualSummaryData> {
  assertAnnualYear(year, now);
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const { range, previousRange, isCurrentYear } = resolveAnnualRange(year, now);
  const restricted = isRowRestricted(user);
  const contractWhere: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    renewedFromId: { not: null },
    signDate: dateFilter(range),
    ...ownerEq(user)
  };
  const customerWhere = (target: DateRange): Prisma.CustomerWhereInput => ({
    deletedAt: null,
    createdAt: dateFilter(target),
    ...ownerEq(user)
  });

  const [
    overview,
    previousOverview,
    series,
    dimensions,
    aging,
    renewal,
    newCustomerCount,
    previousNewCustomerCount,
    dictionaries
  ] = await Promise.all([
    getOverview(user, range),
    getOverview(user, previousRange),
    getTimeSeries(user, range),
    getAnnualDimensions(user, range),
    getAnnualAgingAt(user, range.to ?? now),
    prisma.contract.aggregate({
      where: contractWhere,
      _count: { _all: true },
      _sum: { totalAmount: true }
    }),
    prisma.customer.count({ where: customerWhere(range) }),
    prisma.customer.count({ where: customerWhere(previousRange) }),
    prisma.dictionary.findMany({
      where: { category: "SERVICE_TYPE", isActive: true },
      select: { code: true, label: true }
    })
  ]);

  const top5Amount = dimensions.customers.slice(0, 5).reduce((sum, row) => sum + row.contractAmount, 0);
  const dictionaryMap = new Map(dictionaries.map((row) => [row.code, row.label]));
  return {
    year,
    scope: restricted ? "PERSONAL" : "COMPANY",
    scopeLabel: restricted ? `${user.name}（${user.employeeNo}）的个人业绩` : "全公司业绩",
    generatedAt: now.toISOString(),
    isCurrentYear,
    range: {
      from: range.from?.toISOString() ?? "",
      to: range.to?.toISOString() ?? ""
    },
    previousRange: {
      from: previousRange.from?.toISOString() ?? "",
      to: previousRange.to?.toISOString() ?? ""
    },
    overview,
    previousOverview,
    yoy: {
      contractAmount: calcGrowthRate(overview.contractAmount, previousOverview.contractAmount),
      invoiceAmount: calcGrowthRate(overview.invoiceAmount, previousOverview.invoiceAmount),
      paymentAmount: calcGrowthRate(overview.paymentAmount, previousOverview.paymentAmount),
      contractCount: calcGrowthRate(overview.contractCount, previousOverview.contractCount),
      newCustomers: calcGrowthRate(newCustomerCount, previousNewCustomerCount)
    },
    series,
    team: restricted ? null : dimensions.team,
    customers: dimensions.customers,
    regions: dimensions.regions,
    customerStats: {
      newCount: newCustomerCount,
      previousNewCount: previousNewCustomerCount,
      activeCount: dimensions.activeCustomerCount,
      top5Concentration: overview.contractAmount > 0
        ? round2(top5Amount / overview.contractAmount * 100)
        : 0
    },
    contractStats: {
      newCount: overview.contractCount - renewal._count._all,
      renewalCount: renewal._count._all,
      renewalAmount: round2(Number(renewal._sum.totalAmount ?? 0)),
      byServiceType: dimensions.serviceTypes.map((row) => ({
        ...row,
        label: dictionaryMap.get(row.key) ?? lookup(SERVICE_TYPE_MAP, row.key)
      }))
    },
    aging,
    historicalNote: HISTORICAL_NOTE
  };
}
