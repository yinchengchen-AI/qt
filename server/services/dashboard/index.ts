import { Prisma } from "@prisma/client";
import { ownerEq } from "@/server/auth/ownership";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import type {
  DashboardActionItem,
  DashboardFlowKpi,
  DashboardSummary,
  DashboardTopCustomer
} from "@/lib/types/dashboard";
import { calcGrowthRate } from "@/lib/statistics/ui";
import { getReceivablePositionDetail } from "@/server/services/statistics";
import type { ReceivablePosition } from "@/lib/types/aging";
import { roundMoney2 } from "@/server/services/statistics/receivable-position";
import { resolveDashboardPeriod, type DashboardRangeInput } from "./range";
import {
  contractSignWhere,
  getDashboardScopeMeta,
  invoiceIssuedWhere,
  paymentReceivedWhere,
  pendingReviewInvoiceWhere,
  type ResolvedInstantRange
} from "./queries";
import { buildDashboardTrendBuckets, pickDashboardTrendGranularity, summarizeDashboardTrend } from "./trend";
import { filterContractActionRows, type ContractActionCategory } from "./actions";
import { loadActiveContractContext, sumContextDecimal, type ActiveContractContext } from "./active-contracts";

function percentOf(numerator: Prisma.Decimal, denominator: Prisma.Decimal): number {
  return denominator.greaterThan(0) ? roundMoney2(numerator.div(denominator).mul(100)) : 0;
}

function toFlowKpi(
  currentSum: Prisma.Decimal.Value,
  currentCount: number,
  previousSum: Prisma.Decimal.Value,
  previousCount: number
): DashboardFlowKpi {
  const amount = roundMoney2(currentSum);
  const previousAmount = roundMoney2(previousSum);
  return {
    amount,
    count: currentCount,
    previousAmount,
    previousCount,
    growthRate: calcGrowthRate(amount, previousAmount),
    countGrowthRate: calcGrowthRate(currentCount, previousCount)
  };
}

function toDashboardReceivables(position: ReceivablePosition, asOf: Date): DashboardSummary["receivables"] {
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

async function loadFlow(user: SessionUser, range: ResolvedInstantRange, prevRange: ResolvedInstantRange) {
  const [cCur, cPrev, iCur, iNeg, iPrev, pCur, pPrev] = await Promise.all([
    prisma.contract.aggregate({ where: contractSignWhere(user, range), _sum: { totalAmount: true }, _count: { _all: true } }),
    prisma.contract.aggregate({ where: contractSignWhere(user, prevRange), _sum: { totalAmount: true }, _count: { _all: true } }),
    prisma.invoice.aggregate({ where: invoiceIssuedWhere(user, range), _sum: { amount: true }, _count: { _all: true } }),
    prisma.invoice.count({ where: { ...invoiceIssuedWhere(user, range), amount: { lt: 0 } } }),
    prisma.invoice.aggregate({ where: invoiceIssuedWhere(user, prevRange), _sum: { amount: true }, _count: { _all: true } }),
    prisma.payment.aggregate({ where: paymentReceivedWhere(user, range), _sum: { amount: true }, _count: { _all: true } }),
    prisma.payment.aggregate({ where: paymentReceivedWhere(user, prevRange), _sum: { amount: true }, _count: { _all: true } })
  ]);
  return {
    contract: toFlowKpi(cCur._sum.totalAmount ?? 0, cCur._count._all, cPrev._sum.totalAmount ?? 0, cPrev._count._all),
    invoice: {
      ...toFlowKpi(iCur._sum.amount ?? 0, iCur._count._all, iPrev._sum.amount ?? 0, iPrev._count._all),
      negativeCount: iNeg
    },
    payment: toFlowKpi(pCur._sum.amount ?? 0, pCur._count._all, pPrev._sum.amount ?? 0, pPrev._count._all)
  };
}

async function loadTrend(user: SessionUser, range: ResolvedInstantRange, preset: DashboardSummary["period"]["preset"]) {
  const [contracts, invoices, payments] = await Promise.all([
    prisma.contract.findMany({ where: contractSignWhere(user, range), select: { signDate: true, totalAmount: true } }),
    prisma.invoice.findMany({ where: invoiceIssuedWhere(user, range), select: { actualIssueDate: true, amount: true } }),
    prisma.payment.findMany({ where: paymentReceivedWhere(user, range), select: { receivedAt: true, amount: true } })
  ]);
  const granularity = pickDashboardTrendGranularity(preset, range.from, range.to);
  const buckets = buildDashboardTrendBuckets(range.from, range.to, granularity);
  return {
    trendGranularity: granularity,
    trend: summarizeDashboardTrend(
      buckets,
      range,
      contracts.map((c) => ({ date: c.signDate, amount: c.totalAmount })),
      invoices.flatMap((i) => (i.actualIssueDate ? [{ date: i.actualIssueDate, amount: i.amount }] : [])),
      payments.map((p) => ({ date: p.receivedAt, amount: p.amount }))
    )
  };
}

async function loadTopCustomers(user: SessionUser, range: ResolvedInstantRange): Promise<DashboardSummary["topCustomers"]> {
  const [contractGroups, paymentGroups] = await Promise.all([
    prisma.contract.groupBy({
      by: ["customerId"],
      where: contractSignWhere(user, range),
      _sum: { totalAmount: true },
      _count: { _all: true }
    }),
    prisma.payment.groupBy({
      by: ["customerId"],
      where: paymentReceivedWhere(user, range),
      _sum: { amount: true }
    })
  ]);

  const contractsByCust = new Map(contractGroups.map((g) => [g.customerId, {
    amount: roundMoney2(g._sum.totalAmount ?? 0),
    count: g._count._all
  }]));
  const paymentsByCust = new Map(paymentGroups.map((g) => [g.customerId, roundMoney2(g._sum.amount ?? 0)]));

  const sortedContracts = [...contractsByCust.entries()]
    .filter(([, v]) => v.amount > 0)
    .sort((a, b) => b[1].amount - a[1].amount || a[0].localeCompare(b[0]));
  const sortedPayments = [...paymentsByCust.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const candidateIds = [...new Set([
    ...sortedContracts.slice(0, 15).map(([id]) => id),
    ...sortedPayments.slice(0, 15).map(([id]) => id)
  ])];
  const customers = candidateIds.length > 0
    ? await prisma.customer.findMany({
        where: { id: { in: candidateIds }, deletedAt: null },
        select: { id: true, name: true, code: true }
      })
    : [];
  const customerMap = new Map(customers.map((c) => [c.id, c]));

  const buildRow = (customerId: string): DashboardTopCustomer | null => {
    const c = customerMap.get(customerId);
    if (!c) return null;
    const cr = contractsByCust.get(customerId);
    return {
      id: c.id,
      name: c.name,
      code: c.code,
      contractCount: cr?.count ?? 0,
      contractAmount: cr?.amount ?? 0,
      paymentAmount: paymentsByCust.get(customerId) ?? 0
    };
  };

  return {
    byContract: sortedContracts.map(([id]) => buildRow(id)).filter((x): x is DashboardTopCustomer => x !== null).slice(0, 5),
    byPayment: sortedPayments.map(([id]) => buildRow(id)).filter((x): x is DashboardTopCustomer => x !== null).slice(0, 5)
  };
}

function buildActions(
  position: ReceivablePosition,
  activeCtx: ActiveContractContext,
  pendingReviewCount: number,
  pendingReviewAmount: number,
  now: Date
): DashboardActionItem[] {
  const contractItem = (
    category: ContractActionCategory,
    meta: { key: DashboardActionItem["key"]; severity: DashboardActionItem["severity"]; title: string; hint: string }
  ): DashboardActionItem => {
    const rows = filterContractActionRows(activeCtx.rows, category, activeCtx.renewedSourceIds, activeCtx.noInvoiceDays, now);
    return {
      ...meta,
      count: rows.length,
      amount: sumContextDecimal(rows, (r) => r.totalAmount),
      unit: "份",
      drilldownType: category
    };
  };

  return [
    {
      key: "overdue-receivable",
      severity: "critical",
      title: "逾期应收",
      count: position.overdueInvoiceCount,
      amount: position.overdueAmount,
      unit: "张",
      hint: "按到期日（空回退开票日），单票未收 > ¥0.01",
      drilldownType: "receivable",
      drilldownBucket: "overdue"
    },
    contractItem("contract-overdue", {
      key: "contract-overdue",
      severity: "critical",
      title: "逾期未完结",
      hint: "生效中且已过到期日（不含已续签源合同）"
    }),
    {
      key: "invoice-pending-review",
      severity: "warning",
      title: "待财务审核",
      count: pendingReviewCount,
      amount: pendingReviewAmount,
      unit: "张",
      hint: "已提交待审核申请（申请金额，非已开票）",
      drilldownType: "invoice-pending-review"
    },
    contractItem("contract-uninvoiced", {
      key: "contract-uninvoiced",
      severity: "warning",
      title: "超期未有效开票",
      hint: `生效满 ${activeCtx.noInvoiceDays} 天且累计开票净额 ≤ ¥0.01`
    }),
    contractItem("contract-expiring", {
      key: "contract-expiring",
      severity: "info",
      title: "7 天内到期",
      hint: "生效中且 7 天内到期（不含已续签源合同）"
    })
  ];
}

/** Dashboard 汇总：区间流量按 from/to，应收时点存量按 resolved.to（预设区间即 now），全程共用单一 now 基准。 */
export async function getDashboardSummary(
  user: SessionUser,
  input: DashboardRangeInput = {},
  now: Date = new Date()
): Promise<DashboardSummary> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const resolved = resolveDashboardPeriod(input, now);
  const range = { from: resolved.from, to: resolved.to };
  const prevRange = {
    from: new Date(resolved.period.previousFrom),
    to: new Date(resolved.period.previousTo)
  };

  const [flow, customersRes, receivableDetail, activeCtx, pendingAgg, topCustomers, trendRes] = await Promise.all([
    loadFlow(user, range, prevRange),
    Promise.all([
      prisma.customer.count({ where: { deletedAt: null, ...ownerEq(user) } }),
      prisma.customer.count({ where: { deletedAt: null, createdAt: { gte: range.from, lte: range.to }, ...ownerEq(user) } })
    ]),
    getReceivablePositionDetail(user, resolved.to),
    loadActiveContractContext(user),
    prisma.invoice.aggregate({ where: pendingReviewInvoiceWhere(user), _sum: { amount: true }, _count: { _all: true } }),
    loadTopCustomers(user, range),
    loadTrend(user, range, resolved.period.preset)
  ]);

  const [totalCustomers, newCustomers] = customersRes;
  const { position } = receivableDetail;
  const totalAmountDec = activeCtx.rows.reduce((s, r) => s.plus(r.totalAmount), new Prisma.Decimal(0));
  const invoicedDec = activeCtx.rows.reduce((s, r) => s.plus(r.invoicedAmount), new Prisma.Decimal(0));
  const paidDec = activeCtx.rows.reduce((s, r) => s.plus(r.paidAmount), new Prisma.Decimal(0));
  const pendingAmount = roundMoney2(pendingAgg._sum.amount ?? 0);
  const scopeMeta = getDashboardScopeMeta(user);

  return {
    meta: {
      generatedAt: now.toISOString(),
      scope: scopeMeta.scope,
      scopeLabel: scopeMeta.scopeLabel,
      rowRestricted: scopeMeta.rowRestricted,
      basis: "due"
    },
    period: resolved.period,
    flow,
    customers: { total: totalCustomers, newInRange: newCustomers },
    receivables: toDashboardReceivables(position, resolved.to),
    fulfillment: {
      activeContractCount: activeCtx.rows.length,
      activeContractAmount: roundMoney2(totalAmountDec),
      invoicedAmount: roundMoney2(invoicedDec),
      paidAmount: roundMoney2(paidDec),
      invoiceProgress: percentOf(invoicedDec, totalAmountDec),
      paymentProgress: percentOf(paidDec, totalAmountDec)
    },
    actions: buildActions(position, activeCtx, pendingAgg._count._all, pendingAmount, now),
    trendGranularity: trendRes.trendGranularity,
    trend: trendRes.trend,
    topCustomers
  };
}

