// 统计服务：合同/开票/回款汇总 + 账龄 + Top10 + 业务人员业绩
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { Prisma } from "@prisma/client";
import { isRowRestricted, ownerEq, ownerViaContract } from "@/server/auth/ownership";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import type { DateRange } from "@/lib/shared/date-range";
import { SERVICE_TYPE_MAP } from "@/lib/shared/enum-maps";
import { getOpenAgingExcludedIssues } from "@/server/services/invoice/data-quality";
import { businessDayDiff } from "@/lib/shared/business-date";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { AnnualAgingData } from "@/lib/types/annual-summary";
import {
  AGING_BUCKET_KEYS,
  type AgingBucketKey,
  type AgingBuckets,
  type ReceivablePosition
} from "@/lib/types/aging";
import {
  bucketOfOverdueDays,
  classifyDueReceivable,
  daysBetweenUtcCalendar,
  summarizeReceivableClasses,
  type DueReceivableClass
} from "./receivable-position";

/**
 * 构造 Prisma DateTimeFilter。fieldName 仅用于在调用处自注释作用字段,
 * 函数本身不依赖字段名（所有日期字段的 filter 结构相同）。
 */
function dateWhere(range: DateRange, _fieldName: "actualIssueDate" | "receivedAt" | "signDate" = "signDate"): Prisma.DateTimeFilter {
  const w: Prisma.DateTimeFilter = {};
  if (range.from) w.gte = range.from;
  if (range.to) w.lte = range.to;
  return w;
}

/** 按 UTC 日历日计算两个 Date 之间的整数天数,避免 86400_000 ms 法在 DST/时区边界差一天 */
function daysBetween(later: Date, earlier: Date): number {
  return daysBetweenUtcCalendar(later, earlier);
}

// 1. 总览：合同额 / 已开票额 / 已回款额 / 未回款额
export async function getOverview(user: SessionUser, range: DateRange) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const where = { deletedAt: null, ...ownerEq(user) };
  const signWhere = { ...where, status: { in: ["ACTIVE", "CLOSED"] }, isLegacyZeroAmount: false, signDate: dateWhere(range) };
  const [contractAgg, invoiceAgg, paymentAgg] = await Promise.all([
    prisma.contract.aggregate({ where: signWhere, _sum: { totalAmount: true }, _count: { _all: true } }),
    prisma.invoice.aggregate({
      where: {
        deletedAt: null,
        status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
        actualIssueDate: dateWhere(range, "actualIssueDate"),
        ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
      },
      _sum: { amount: true },
      _count: { _all: true }
    }),
    prisma.payment.aggregate({
      where: {
        deletedAt: null,
        status: { in: ["CONFIRMED", "RECONCILED"] },
        receivedAt: dateWhere(range, "receivedAt"),
        ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
      },
      _sum: { amount: true },
      _count: { _all: true }
    })
  ]);
  const contractAmount = new Prisma.Decimal(contractAgg._sum.totalAmount ?? 0);
  const invoiceAmount = new Prisma.Decimal(invoiceAgg._sum.amount ?? 0);
  const paymentAmount = new Prisma.Decimal(paymentAgg._sum.amount ?? 0);
  // 未回款 = 已开票 - 已回款。paymentAmount 包含未挂账到发票的预付款,
  // 可能大于 invoiceAmount(此时算出的"未回款"为负),clamp 到 0 防止出现 -¥X
  const unpaidRaw = invoiceAmount.minus(paymentAmount);
  return {
    contractAmount: round2(contractAmount),
    invoiceAmount: round2(invoiceAmount),
    paymentAmount: round2(paymentAmount),
    unpaidAmount: round2(unpaidRaw.greaterThan(0) ? unpaidRaw : 0),
    invoiceRate: contractAmount.greaterThan(0) ? round2(invoiceAmount.div(contractAmount).mul(100)) : 0,
    paymentRate: invoiceAmount.greaterThan(0) ? round2(paymentAmount.div(invoiceAmount).mul(100)) : 0,
    contractCount: contractAgg._count._all,
    invoiceCount: invoiceAgg._count._all,
    paymentCount: paymentAgg._count._all
  };
}

// 2. 时间序列（按月分组）
export async function getTimeSeries(user: SessionUser, range: DateRange) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  // 拉原始数据 → 在 JS 端分桶（更灵活，避免 PG generate_series + group by 复杂度）
  const from = range.from ?? new Date(Date.now() - 365 * 86400_000);
  const to = range.to ?? new Date();

  const [contracts, invoices, payments] = await Promise.all([
    prisma.contract.findMany({
      where: {
        deletedAt: null,
        status: { in: ["ACTIVE", "CLOSED"] },
        isLegacyZeroAmount: false,
        signDate: { gte: from, lte: to },
        ...ownerEq(user)
      },
      select: { signDate: true, totalAmount: true }
    }),
    prisma.invoice.findMany({
      where: {
        deletedAt: null,
        status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
        actualIssueDate: { gte: from, lte: to },
        ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
      },
      select: { actualIssueDate: true, amount: true }
    }),
    prisma.payment.findMany({
      where: {
        deletedAt: null,
        status: { in: ["CONFIRMED", "RECONCILED"] },
        receivedAt: { gte: from, lte: to },
        ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
      },
      select: { receivedAt: true, amount: true }
    })
  ]);

  // 生成月份键
  const months: string[] = [];
  const cursor = new Date(from.getFullYear(), from.getMonth(), 1);
  const end = new Date(to.getFullYear(), to.getMonth(), 1);
  while (cursor <= end) {
    months.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`);
    cursor.setMonth(cursor.getMonth() + 1);
  }

  const buckets = new Map<string, { contract: Prisma.Decimal; invoice: Prisma.Decimal; payment: Prisma.Decimal }>();
  for (const m of months) buckets.set(m, { contract: new Prisma.Decimal(0), invoice: new Prisma.Decimal(0), payment: new Prisma.Decimal(0) });

  for (const c of contracts) {
    const d = new Date(c.signDate);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const b = buckets.get(k);
    if (b) b.contract = b.contract.plus(c.totalAmount);
  }
  for (const i of invoices) {
    if (!i.actualIssueDate) continue;
    const d = new Date(i.actualIssueDate);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const b = buckets.get(k);
    if (b) b.invoice = b.invoice.plus(i.amount);
  }
  for (const p of payments) {
    const d = new Date(p.receivedAt);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const b = buckets.get(k);
    if (b) b.payment = b.payment.plus(p.amount);
  }

  return months.map((m) => ({
    month: m,
    contractAmount: round2(buckets.get(m)!.contract),
    invoiceAmount: round2(buckets.get(m)!.invoice),
    paymentAmount: round2(buckets.get(m)!.payment),
  }));
}

// 3. 应收账款账龄
// 返回: { buckets, total, rows, summary, byCustomer, byOwner, pagination }
//   - buckets: 4 桶(0-30 / 31-60 / 61-90 / 90+)金额合计,供 dashboard / 老接口
//   - total: 全部超期发票数(可能 > pagination.total,因为分页被截)
//   - rows: 当前页的发票列表(默认 page=1 pageSize=20)
//   - summary: KPI 汇总(应收总额 / 90+ 余额 / 最高单笔 / 涉及客户数 / 涉及业务人员数)
//   - byCustomer / byOwner: 客户 / 业务人员 维度的桶分布 Top 20
//   - pagination: { page, pageSize, total, totalPages }
// 旧字段(buckets/total/rows)保持不变以保证 dashboard 兼容;rows 截到 pageSize,
// 老接口默认 pageSize=100 还原"全量"行为(避免老 dashboard 拿到 20 条)。
export type AgingQuery = {
  basis?: "issue" | "due";
  customerId?: string;
  ownerUserId?: string;
  contractId?: string;
  buckets?: string[]; // 过滤:只保留这些桶
  minAmount?: number; // 过滤:剩余未收 >= minAmount
  page?: number;
  pageSize?: number;
  sort?: "daysOverdue:desc" | "amount:desc" | "customerName:asc";
  // 报表中心:按发票开具/到期日期范围过滤
  from?: Date;
  to?: Date;
  /** 统计时点，默认当前时间；用于保证卡片区间的 asOf 与账龄/回款核销时点一致 */
  asOf?: Date;
};

export type AgingRow = {
  invoiceId: string;
  invoiceNo: string;
  customerId: string;
  customerName: string;
  contractId: string;
  contractNo: string | null;
  ownerUserId: string;
  ownerName: string;
  daysOverdue: number;
  remaining: number;
  bucket: AgingBucketKey;
  status: string;
  basisUsed: "issue" | "due";
};

export type AgingDimensionRow = {
  key: string;
  name: string;
  code: string | null;
  totalReceivable: number;
  bucket0_30: number;
  bucket31_60: number;
  bucket61_90: number;
  bucket90: number;
  over90Ratio: number;
  invoiceCount: number;
};

export type AgingSummary = {
  totalReceivable: number;
  over90Amount: number;
  over90Ratio: number;
  largestInvoice: { invoiceId: string; invoiceNo: string; remaining: number } | null;
  customerCount: number;
  ownerCount: number;
  dataQualityExcludedAmount: number;
  dataQualityExcludedInvoiceCount: number;
};

export type DataQualityExcluded = {
  amount: number;
  invoiceCount: number;
  byCode: Record<string, { amount: number; invoiceCount: number }>;
};

export type AgingResult = {
  buckets: AgingBuckets;
  total: number;
  rows: AgingRow[];
  summary: AgingSummary;
  /** 时点未收发票余额三类互斥拆分（固定按到期基准，不受分页/桶筛选/最小金额过滤影响） */
  position: ReceivablePosition;
  byCustomer: AgingDimensionRow[];
  byOwner: AgingDimensionRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  basisUsed: "issue" | "due";
  dataQualityExcluded: DataQualityExcluded;
};

function bucketOf(days: number): AgingBucketKey {
  // 所有调用方均已排除基准日晚于 asOf 的记录（days >= 0）
  return bucketOfOverdueDays(days);
}

/** 时点应收明细条目：cls.kind !== "skip"（已纳入 position 统计的发票），供 Dashboard 同源下钻使用。 */
export type ReceivablePositionEntry = {
  invoiceId: string;
  invoiceNo: string;
  customerId: string;
  customerName: string;
  contractId: string;
  contractNo: string | null;
  ownerUserId: string;
  ownerName: string;
  status: string;
  actualIssueDate: Date | null;
  dueDate: Date | null;
  invoiceAmount: number;
  paidAmount: number;
  remaining: number;
  cls: DueReceivableClass;
};

function summarizeAgingBuckets(rows: AgingRow[]): AgingBuckets {
  const buckets = Object.fromEntries(AGING_BUCKET_KEYS.map((key) => [key, 0])) as AgingBuckets;
  for (const row of rows) buckets[row.bucket] = round2(buckets[row.bucket] + row.remaining);
  return buckets;
}

async function getAgingBaseRows(
  user: SessionUser,
  query: AgingQuery
): Promise<{
  rows: AgingRow[];
  dataQualityExcluded: DataQualityExcluded;
  position: ReceivablePosition;
  positionEntries: ReceivablePositionEntry[];
}> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const basis = query.basis ?? "due";
  const now = query.asOf ?? new Date();
  const baseWhere: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: "ISSUED",
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
  if (query.customerId) baseWhere.customerId = query.customerId;
  if (query.contractId) baseWhere.contractId = query.contractId;
  if (query.ownerUserId) {
    // 行级隔离修复: 受限角色(SALES/EXPERT)的 ownerUserId 强制为自己,
    // 否则入参会展开覆盖 ownerViaContract 注入的隔离条件造成越权 (IDOR)
    const effectiveOwnerId = isRowRestricted(user) ? user.id : query.ownerUserId;
    const existing = (baseWhere.contract ?? {}) as Prisma.ContractWhereInput;
    baseWhere.contract = { ...existing, ownerUserId: effectiveOwnerId } as Prisma.InvoiceWhereInput["contract"];
  }
  if (query.from || query.to) {
    const dateFilter: Prisma.DateTimeFilter = {};
    if (query.from) dateFilter.gte = query.from;
    if (query.to) dateFilter.lte = query.to;
    if (basis === "issue") {
      baseWhere.actualIssueDate = dateFilter;
    } else {
      baseWhere.dueDate = dateFilter;
    }
  }

  const invoices = await prisma.invoice.findMany({
    where: baseWhere,
    select: {
      id: true,
      invoiceNo: true,
      applicationNo: true,
      amount: true,
      actualIssueDate: true,
      dueDate: true,
      customerId: true,
      customerName: true,
      contractId: true,
      status: true,
      contract: { select: { contractNo: true, ownerUserId: true, owner: { select: { name: true } } } }
    }
  });
  const dqMap = await getOpenAgingExcludedIssues(invoices.map((i) => i.id));
  const paid = await prisma.payment.groupBy({
    by: ["invoiceId"],
    where: {
      invoiceId: { in: invoices.map((i) => i.id) },
      status: { in: ["CONFIRMED", "RECONCILED"] },
      deletedAt: null,
      receivedAt: { lte: now }
    },
    _sum: { amount: true }
  });
  const paidMap = new Map<string, number>();
  for (const p of paid) paidMap.set(p.invoiceId!, Number(p._sum.amount ?? 0));

  const rows: AgingRow[] = [];
  const positionEntries: ReceivablePositionEntry[] = [];
  const dataQualityExcluded: DataQualityExcluded = {
    amount: 0,
    invoiceCount: 0,
    byCode: {}
  };
  const dqInvoiceCountByCode = new Map<string, number>();
  const dqAmountByCode = new Map<string, number>();
  for (const inv of invoices) {
    const paidAmount = paidMap.get(inv.id) ?? 0;
    const isDqExcluded = Boolean(dqMap.get(inv.id)?.length);
    const dueCls = classifyDueReceivable(
      {
        amount: inv.amount,
        paidAmount,
        actualIssueDate: inv.actualIssueDate,
        dueDate: inv.dueDate,
        isDqExcluded
      },
      now
    );
    if (dueCls.kind !== "skip") {
      positionEntries.push({
        invoiceId: inv.id,
        // 正式号可空: 展示退化为申请单号
        invoiceNo: inv.invoiceNo || inv.applicationNo,
        customerId: inv.customerId,
        customerName: inv.customerName,
        contractId: inv.contractId,
        contractNo: inv.contract?.contractNo ?? null,
        ownerUserId: inv.contract?.ownerUserId ?? "",
        ownerName: inv.contract?.owner?.name ?? "-",
        status: inv.status,
        actualIssueDate: inv.actualIssueDate,
        dueDate: inv.dueDate,
        invoiceAmount: round2(inv.amount),
        paidAmount: round2(paidAmount),
        remaining: dueCls.remaining,
        cls: dueCls
      });
    }
    const basisDate = basis === "issue" ? inv.actualIssueDate : inv.dueDate ?? inv.actualIssueDate;
    if (!basisDate) continue;
    // 与年度/快照口径一致：基准日晚于 asOf（未到期）不算逾期，更不得因负天数掉进 90+
    if (now.getTime() < basisDate.getTime()) continue;
    const days = daysBetween(now, new Date(basisDate));
    const remain = new Prisma.Decimal(inv.amount).minus(paidAmount);
    if (remain.lessThanOrEqualTo(0.01)) continue;
    if (isDqExcluded) {
      const amount = round2(remain);
      dataQualityExcluded.amount = round2(dataQualityExcluded.amount + amount);
      dataQualityExcluded.invoiceCount += 1;
      for (const code of dqMap.get(inv.id)!) {
        dqAmountByCode.set(code, round2((dqAmountByCode.get(code) ?? 0) + amount));
        dqInvoiceCountByCode.set(code, (dqInvoiceCountByCode.get(code) ?? 0) + 1);
      }
      continue;
    }
    rows.push({
      invoiceId: inv.id,
      invoiceNo: inv.invoiceNo || inv.applicationNo,
      customerId: inv.customerId,
      customerName: inv.customerName,
      contractId: inv.contractId,
      contractNo: null,
      ownerUserId: inv.contract?.ownerUserId ?? "",
      ownerName: inv.contract?.owner?.name ?? "-",
      daysOverdue: days,
      remaining: round2(remain),
      bucket: bucketOf(days),
      status: inv.status,
      basisUsed: basis
    });
  }
  dataQualityExcluded.byCode = Object.fromEntries(
    [...dqAmountByCode.entries()].map(([code, amount]) => [
      code,
      { amount, invoiceCount: dqInvoiceCountByCode.get(code) ?? 0 }
    ])
  );
  return {
    rows,
    dataQualityExcluded,
    position: summarizeReceivableClasses(positionEntries.map((entry) => entry.cls)),
    positionEntries
  };
}

/** 供 Dashboard 汇总与同源于钻取复用的时点应收明细与 position（单次基础查询）。 */
export async function getReceivablePositionDetail(
  user: SessionUser,
  asOf: Date = new Date()
): Promise<{ position: ReceivablePosition; entries: ReceivablePositionEntry[] }> {
  const { position, positionEntries } = await getAgingBaseRows(user, { basis: "due", asOf });
  return { position, entries: positionEntries };
}

export async function getInvoiceAgingBuckets(user: SessionUser): Promise<AgingBuckets> {
  const { rows } = await getAgingBaseRows(user, {});
  return summarizeAgingBuckets(rows);
}

export async function getInvoiceAging(
  user: SessionUser,
  query: AgingQuery = {}
): Promise<AgingResult> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 100));
  const sort = query.sort ?? "daysOverdue:desc";
  const { rows: baseRows, dataQualityExcluded, position } = await getAgingBaseRows(user, query);

  const contractIds = [...new Set(baseRows.map((row) => row.contractId))];
  const contracts = contractIds.length > 0
    ? await prisma.contract.findMany({
        where: { id: { in: contractIds } },
        select: { id: true, contractNo: true }
      })
    : [];
  const contractNoMap = new Map(contracts.map((c) => [c.id, c.contractNo]));
  const allRows = baseRows.map((row) => ({
    ...row,
    contractNo: contractNoMap.get(row.contractId) ?? null
  }));

  // 5) 应用桶过滤 + 最小金额过滤
  const bucketsFilter = query.buckets && query.buckets.length > 0 ? new Set(query.buckets as AgingBucketKey[]) : null;
  const minAmount = typeof query.minAmount === "number" && query.minAmount > 0 ? query.minAmount : 0;
  const filtered = allRows.filter((r) => {
    if (bucketsFilter && !bucketsFilter.has(r.bucket)) return false;
    if (r.remaining < minAmount) return false;
    return true;
  });

  // 6) 排序
  filtered.sort((a, b) => {
    if (sort === "amount:desc") return b.remaining - a.remaining || b.daysOverdue - a.daysOverdue;
    if (sort === "customerName:asc") return a.customerName.localeCompare(b.customerName, "zh-CN");
    return b.daysOverdue - a.daysOverdue;
  });

  // 7) 分桶汇总(对全量 filtered,不是仅当前页 — KPI 反映全部超期)
  const buckets = summarizeAgingBuckets(filtered);

  // 8) 维度聚合(byCustomer / byOwner)
  const byCustomer = aggregateByDimension(filtered, "customerId", "customerName");
  const byOwner = aggregateByDimension(filtered, "ownerUserId", "ownerName");

  // 9) Summary
  const totalReceivable = round2(filtered.reduce((s, r) => s + r.remaining, 0));
  const over90Amount = round2(buckets["90+"]);
  const over90Ratio = totalReceivable > 0 ? round2((over90Amount / totalReceivable) * 100) : 0;
  const largest = filtered.length > 0 ? filtered.reduce((a, b) => (b.remaining > a.remaining ? b : a)) : null;
  const customerCount = new Set(filtered.map((r) => r.customerId)).size;
  const ownerCount = new Set(filtered.map((r) => r.ownerUserId).filter(Boolean)).size;

  // 10) 分页
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);

  return {
    buckets,
    total, // 老字段:全量超期数
    rows: pageRows, // 老字段:当前页(分页后)
    position,
    summary: {
      totalReceivable,
      over90Amount,
      over90Ratio,
      largestInvoice: largest
        ? { invoiceId: largest.invoiceId, invoiceNo: largest.invoiceNo, remaining: largest.remaining }
        : null,
      customerCount,
      ownerCount,
      dataQualityExcludedAmount: dataQualityExcluded.amount,
      dataQualityExcludedInvoiceCount: dataQualityExcluded.invoiceCount
    },
    byCustomer,
    byOwner,
    pagination: { page, pageSize, total, totalPages },
    basisUsed: query.basis ?? "due",
    dataQualityExcluded
  };
}

function aggregateByDimension(
  rows: AgingRow[],
  idKey: "customerId" | "ownerUserId",
  nameKey: "customerName" | "ownerName"
): AgingDimensionRow[] {
  const map = new Map<string, AgingDimensionRow>();
  for (const r of rows) {
    const id = r[idKey];
    if (!id) continue;
    const existing = map.get(id);
    if (existing) {
      existing.totalReceivable = round2(existing.totalReceivable + r.remaining);
      if (r.bucket === "0-30") existing.bucket0_30 = round2(existing.bucket0_30 + r.remaining);
      else if (r.bucket === "31-60") existing.bucket31_60 = round2(existing.bucket31_60 + r.remaining);
      else if (r.bucket === "61-90") existing.bucket61_90 = round2(existing.bucket61_90 + r.remaining);
      else if (r.bucket === "90+") existing.bucket90 = round2(existing.bucket90 + r.remaining);
      existing.invoiceCount += 1;
    } else {
      map.set(id, {
        key: id,
        name: r[nameKey],
        code: null,
        totalReceivable: round2(r.remaining),
        bucket0_30: r.bucket === "0-30" ? round2(r.remaining) : 0,
        bucket31_60: r.bucket === "31-60" ? round2(r.remaining) : 0,
        bucket61_90: r.bucket === "61-90" ? round2(r.remaining) : 0,
        bucket90: r.bucket === "90+" ? round2(r.remaining) : 0,
        over90Ratio: 0,
        invoiceCount: 1
      });
    }
  }
  const list = Array.from(map.values());
  for (const x of list) {
    x.over90Ratio = x.totalReceivable > 0 ? round2((x.bucket90 / x.totalReceivable) * 100) : 0;
  }
  list.sort((a, b) => b.totalReceivable - a.totalReceivable);
  return list;
}

// 3.1 客户 / 业务人员 维度的 Top N(独立接口,不限 pageSize)
// 直接走 prisma groupBy 拿全量聚合,避免依赖 getInvoiceAging 的 pageSize 截断.
// bucket 分段在 JS 端按 (today - basisDate) 算 days 然后 bucketOf().
// 同一笔 invoice 在不同 basis 下可能落到不同桶, 但 amount / paid 不变, 所以聚合逻辑稳定.
async function getAgingByDimensionGrouped(
  user: SessionUser,
  basis: "issue" | "due",
  dim: "customer" | "owner",
  asOf: Date = new Date()
): Promise<AgingDimensionRow[]> {
  // 1) 拉所有 ISSUED 发票的基础数据 (amount, basis date, customerId/ownerUserId, customerName/ownerName)
  const baseWhere: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: "ISSUED",
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
  const invoices = await prisma.invoice.findMany({
    where: baseWhere,
    select: {
      id: true,
      amount: true,
      actualIssueDate: true,
      dueDate: true,
      customerId: true,
      customerName: true,
      contract: { select: { ownerUserId: true, owner: { select: { name: true } } } }
    }
  });
  if (invoices.length === 0) return [];
  const dqMap = await getOpenAgingExcludedIssues(invoices.map((i) => i.id));
  // 2) 一次 groupBy 拿所有"仍生效回款"
  const paid = await prisma.payment.groupBy({
    by: ["invoiceId"],
    where: {
      invoiceId: { in: invoices.map((i) => i.id) },
      status: { in: ["CONFIRMED", "RECONCILED"] },
      deletedAt: null,
      receivedAt: { lte: asOf }
    },
    _sum: { amount: true }
  });
  const paidMap = new Map<string, number>();
  for (const p of paid) paidMap.set(p.invoiceId!, Number(p._sum.amount ?? 0));
  // 3) 在内存里算 days/remaining/bucket, 然后按 dim key 聚合
  const now = asOf;
  const agg = new Map<string, AgingDimensionRow>();
  for (const inv of invoices) {
    const basisDate = basis === "issue" ? inv.actualIssueDate : inv.dueDate ?? inv.actualIssueDate;
    if (!basisDate) continue;
    const remain = new Prisma.Decimal(inv.amount).minus(paidMap.get(inv.id) ?? 0);
    if (remain.lessThanOrEqualTo(0.01)) continue;
    if (now.getTime() < basisDate.getTime()) continue;
    if (dqMap.get(inv.id)?.length) continue;
    const days = daysBetween(now, new Date(basisDate));
    const bucket = bucketOf(days);
    const key = dim === "customer" ? inv.customerId : (inv.contract?.ownerUserId ?? "");
    if (!key) continue;
    const name = dim === "customer" ? inv.customerName : (inv.contract?.owner?.name ?? "-");
    const existing = agg.get(key);
    if (existing) {
      existing.totalReceivable = round2(new Prisma.Decimal(existing.totalReceivable).plus(remain));
      if (bucket === "0-30") existing.bucket0_30 = round2(new Prisma.Decimal(existing.bucket0_30).plus(remain));
      else if (bucket === "31-60") existing.bucket31_60 = round2(new Prisma.Decimal(existing.bucket31_60).plus(remain));
      else if (bucket === "61-90") existing.bucket61_90 = round2(new Prisma.Decimal(existing.bucket61_90).plus(remain));
      else if (bucket === "90+") existing.bucket90 = round2(new Prisma.Decimal(existing.bucket90).plus(remain));
      existing.invoiceCount += 1;
    } else {
      agg.set(key, {
        key,
        name,
        code: null,
        totalReceivable: round2(remain),
        bucket0_30: bucket === "0-30" ? round2(remain) : 0,
        bucket31_60: bucket === "31-60" ? round2(remain) : 0,
        bucket61_90: bucket === "61-90" ? round2(remain) : 0,
        bucket90: bucket === "90+" ? round2(remain) : 0,
        over90Ratio: 0,
        invoiceCount: 1
      });
    }
  }
  const list = Array.from(agg.values());
  for (const x of list) {
    x.over90Ratio = x.totalReceivable > 0 ? round2((x.bucket90 / x.totalReceivable) * 100) : 0;
  }
  list.sort((a, b) => b.totalReceivable - a.totalReceivable);
  return list;
}

export async function getAgingByCustomer(
  user: SessionUser,
  query: { basis?: "issue" | "due"; limit?: number; minAmount?: number; asOf?: Date } = {}
) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const basis = query.basis ?? "due";
  let list = await getAgingByDimensionGrouped(user, basis, "customer", query.asOf);
  if (typeof query.minAmount === "number" && query.minAmount > 0) {
    list = list.filter((x) => x.totalReceivable >= query.minAmount!);
  }
  return list.slice(0, query.limit ?? 20);
}

export async function getAgingByOwner(
  user: SessionUser,
  query: { basis?: "issue" | "due"; limit?: number; asOf?: Date } = {}
) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const basis = query.basis ?? "due";
  const list = await getAgingByDimensionGrouped(user, basis, "owner", query.asOf);
  return list.slice(0, query.limit ?? 20);
}

// 3.2 未开票合同预警
// 筛 status=ACTIVE 且净有效开票（INVOICE_ISSUED_AMOUNT_STATUSES）<= MONEY_TOLERANCE 的合同,按 signDate 升序;
// daysSinceSign = 东八区业务日差(now, signDate); thresholdDays 未传时读在线 linkage.noInvoiceDays。
export type UninvoicedContractRow = {
  contractId: string;
  contractNo: string;
  customerId: string;
  customerName: string;
  signDate: string;
  totalAmount: number;
  daysSinceSign: number;
  ownerUserId: string;
  ownerName: string;
  thresholdDays: number;
  isOverdue: boolean; // daysSinceSign > thresholdDays
};

export async function getUninvoicedContracts(
  user: SessionUser,
  query: {
    thresholdDays?: number;
    limit?: number;
    customerId?: string;
    ownerUserId?: string;
    contractId?: string;
  } = {}
): Promise<UninvoicedContractRow[]> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  let thresholdDays = query.thresholdDays;
  if (thresholdDays === undefined) {
    await ensureConfigFresh();
    thresholdDays = getConfig<number>("linkage.noInvoiceDays") ?? 30;
  }
  if (!Number.isFinite(thresholdDays) || thresholdDays < 0) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "thresholdDays 必须是有效非负数字", 400);
  }
  const limit = query.limit !== undefined && Number.isInteger(query.limit)
    ? Math.min(1000, Math.max(1, query.limit))
    : 50;
  const now = new Date();
  const ownerAnd: Prisma.ContractWhereInput[] = [];
  if (isRowRestricted(user)) ownerAnd.push({ ownerUserId: user.id });
  if (query.ownerUserId) ownerAnd.push({ ownerUserId: query.ownerUserId });

  // 拉候选 ACTIVE 合同（共享 customerId/ownerUserId/contractId 筛选 + 统计 owner 口径取交集，防受限角色越权）
  const contracts = await prisma.contract.findMany({
    where: {
      deletedAt: null,
      status: "ACTIVE",
      isLegacyZeroAmount: false,
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.contractId ? { id: query.contractId } : {}),
      ...(ownerAnd.length > 0 ? { AND: ownerAnd } : {}),
    },
    select: {
      id: true,
      contractNo: true,
      customerId: true,
      customerName: true,
      signDate: true,
      totalAmount: true,
      ownerUserId: true,
      owner: { select: { name: true } }
    },
    orderBy: { signDate: "asc" }
  });
  if (contracts.length === 0) return [];

  // 一次性 groupBy 聚合净有效开票额（含 RED_FLUSHED 原票 +A 与红冲负票 -A），不靠“存在任意 ISSUED 行”
  const invoicedRows = await prisma.invoice.groupBy({
    by: ["contractId"],
    where: {
      deletedAt: null,
      status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
      contractId: { in: contracts.map((c) => c.id) }
    },
    _sum: { amount: true }
  });
  const netInvoicedByContract = new Map(
    invoicedRows.map((r) => [r.contractId, new Prisma.Decimal(r._sum.amount ?? 0)] as const),
  );

  const rows: UninvoicedContractRow[] = [];
  for (const c of contracts) {
    const netInvoiced = netInvoicedByContract.get(c.id) ?? new Prisma.Decimal(0);
    if (netInvoiced.greaterThan(MONEY_TOLERANCE)) continue;
    const days = businessDayDiff(now, new Date(c.signDate));
    rows.push({
      contractId: c.id,
      contractNo: c.contractNo,
      customerId: c.customerId,
      customerName: c.customerName,
      signDate: c.signDate.toISOString(),
      totalAmount: round2(Number(c.totalAmount)),
      daysSinceSign: days,
      ownerUserId: c.ownerUserId,
      ownerName: c.owner?.name ?? "-",
      thresholdDays,
      isOverdue: days > thresholdDays
    });
  }
  return rows.slice(0, limit);
}

// 3.3 账龄趋势(近 N 天,默认 30)
// 实现:非受限角色优先读 AgingSnapshot 预计算表(job 每日 01:00 UTC 写近 30 天),
//   单次 findMany 得到 N 天曲线;快照缺失的日期回退实时计算保持曲线连续。
// 受限角色 (SALES/EXPERT) 因快照是全局口径(无 owner 维度),恒走实时计算以维持行级隔离。
export async function getAgingTrend(
  user: SessionUser,
  query: { days?: number; basis?: "issue" | "due" } = {}
) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const days = Math.min(180, Math.max(1, query.days ?? 30));
  const basis = query.basis ?? "due";
  const now = new Date();
  // 把 now 截到 UTC 0 点,避免漂移
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  const out: Array<{ date: string; total: number; byBucket: AgingBuckets; dataQualityExcluded: number }> = [];

  if (isRowRestricted(user)) {
    // 受限角色:快照无 owner 维度,回退实时计算
    for (let i = days - 1; i >= 0; i--) {
      const asOf = new Date(todayUtc);
      asOf.setUTCDate(asOf.getUTCDate() - i);
      // 未来日期不计算(如时区差异导致的偏差兜底)
      if (asOf.getTime() > Date.now()) continue;
      const point = await getInvoiceAgingForDate(user, basis, asOf);
      out.push({
        date: asOf.toISOString().slice(0, 10),
        total: round2(point.bucket0_30 + point.bucket31_60 + point.bucket61_90 + point.bucket90),
        byBucket: { "0-30": point.bucket0_30, "31-60": point.bucket31_60, "61-90": point.bucket61_90, "90+": point.bucket90 },
        dataQualityExcluded: point.dataQualityExcluded
      });
    }
    return out;
  }

  // 非受限:读 AgingSnapshot 表,单次 findMany 覆盖整段区间
  const from = new Date(todayUtc);
  from.setUTCDate(from.getUTCDate() - (days - 1));
  const snaps = await prisma.agingSnapshot.findMany({
    where: { basis, asOfDate: { gte: from, lte: todayUtc } },
    orderBy: { asOfDate: "asc" }
  });
  const snapByDate = new Map(snaps.map((s) => [s.asOfDate.toISOString().slice(0, 10), s]));

  for (let i = days - 1; i >= 0; i--) {
    const asOf = new Date(todayUtc);
    asOf.setUTCDate(asOf.getUTCDate() - i);
    if (asOf.getTime() > Date.now()) continue;
    const dateKey = asOf.toISOString().slice(0, 10);
    const snap = snapByDate.get(dateKey);
    if (snap) {
      out.push({
        date: dateKey,
        total: round2(snap.totalReceivable),
        byBucket: {
          "0-30": round2(snap.bucket0_30),
          "31-60": round2(snap.bucket31_60),
          "61-90": round2(snap.bucket61_90),
          "90+": round2(snap.bucket90)
        },
        dataQualityExcluded: round2(snap.dataQualityExcluded)
      });
      continue;
    }
    // 快照缺失(job 尚未覆盖该日):回退实时计算,保证曲线连续
    const point = await getInvoiceAgingForDate(user, basis, asOf);
    out.push({
      date: dateKey,
      total: round2(point.bucket0_30 + point.bucket31_60 + point.bucket61_90 + point.bucket90),
      byBucket: { "0-30": point.bucket0_30, "31-60": point.bucket31_60, "61-90": point.bucket61_90, "90+": point.bucket90 },
      dataQualityExcluded: point.dataQualityExcluded
    });
  }
  return out;
}

type TrendBucket = { bucket0_30: number; bucket31_60: number; bucket61_90: number; bucket90: number; dataQualityExcluded: number };

function endOfDayUtc(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}

async function getInvoiceAgingForDate(
  user: SessionUser,
  basis: "issue" | "due",
  asOf: Date
): Promise<TrendBucket> {
  // 与 getInvoiceAging 主体同口径,只把"现在"换成 asOf
  const baseWhere: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: "ISSUED",
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
  const invoices = await prisma.invoice.findMany({
    where: baseWhere,
    select: { id: true, amount: true, actualIssueDate: true, dueDate: true }
  });
  if (invoices.length === 0) {
    return { bucket0_30: 0, bucket31_60: 0, bucket61_90: 0, bucket90: 0, dataQualityExcluded: 0 };
  }
  const dqMap = await getOpenAgingExcludedIssues(invoices.map((i) => i.id));
  const paid = await prisma.payment.groupBy({
    by: ["invoiceId"],
    where: {
      invoiceId: { in: invoices.map((i) => i.id) },
      status: { in: ["CONFIRMED", "RECONCILED"] },
      // asOf 当日 23:59:59 之前已到账的回款都算"已到账" — 避免 UTC 0 点切分
      // 把当天已发生但晚于 0 点的回款漏掉,导致趋势在边界日跳变.
      receivedAt: { lte: endOfDayUtc(asOf) },
      deletedAt: null
    },
    _sum: { amount: true }
  });
  const paidMap = new Map<string, number>();
  for (const p of paid) paidMap.set(p.invoiceId!, Number(p._sum.amount ?? 0));

  const out = { bucket0_30: 0, bucket31_60: 0, bucket61_90: 0, bucket90: 0, dataQualityExcluded: 0 } as TrendBucket;
  for (const inv of invoices) {
    const basisDate = basis === "issue" ? inv.actualIssueDate : inv.dueDate ?? inv.actualIssueDate;
    if (!basisDate) continue;
    const remain = new Prisma.Decimal(inv.amount).minus(paidMap.get(inv.id) ?? 0);
    if (remain.lessThanOrEqualTo(0.01)) continue;
    if (dqMap.get(inv.id)?.length) {
      out.dataQualityExcluded = round2(new Prisma.Decimal(out.dataQualityExcluded).plus(remain));
      continue;
    }
    // asOf 必须 >= basisDate 才算"已超期"
    if (asOf.getTime() < new Date(basisDate).getTime()) continue;
    const days = daysBetween(asOf, new Date(basisDate));
    const b = bucketOf(days);
    if (b === "0-30") out.bucket0_30 = round2(new Prisma.Decimal(out.bucket0_30).plus(remain));
    else if (b === "31-60") out.bucket31_60 = round2(new Prisma.Decimal(out.bucket31_60).plus(remain));
    else if (b === "61-90") out.bucket61_90 = round2(new Prisma.Decimal(out.bucket61_90).plus(remain));
    else out.bucket90 = round2(new Prisma.Decimal(out.bucket90).plus(remain));
  }
  return out;
}

// 年度总结专用:精确到 asOf 时刻的逾期应收,不把当前时刻扩张到 UTC 日末。
export async function getAnnualAgingAt(user: SessionUser, asOf: Date): Promise<AnnualAgingData> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const empty: AnnualAgingData = {
    buckets: { "0-30": 0, "31-60": 0, "61-90": 0, "90+": 0 },
    totalReceivable: 0,
    over90Amount: 0,
    over90Ratio: 0,
    dataQualityExcludedAmount: 0,
    dataQualityExcludedInvoiceCount: 0,
    customers: []
  };
  const invoices = await prisma.invoice.findMany({
    where: {
      deletedAt: null,
      status: "ISSUED",
      actualIssueDate: { lte: asOf },
      ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
    },
    select: {
      id: true,
      customerId: true,
      customerName: true,
      amount: true,
      actualIssueDate: true,
      dueDate: true
    }
  });
  if (invoices.length === 0) return empty;

  const [dqMap, paid] = await Promise.all([
    getOpenAgingExcludedIssues(invoices.map((invoice) => invoice.id)),
    prisma.payment.groupBy({
      by: ["invoiceId"],
      where: {
        invoiceId: { in: invoices.map((invoice) => invoice.id) },
        status: { in: ["CONFIRMED", "RECONCILED"] },
        receivedAt: { lte: asOf },
        deletedAt: null
      },
      _sum: { amount: true }
    })
  ]);
  const paidMap = new Map(paid.map((row) => [row.invoiceId, new Prisma.Decimal(row._sum.amount ?? 0)]));
  const customerMap = new Map<string, { name: string; total: Prisma.Decimal; over90: Prisma.Decimal; count: number }>();
  let dataQualityExcludedAmount = new Prisma.Decimal(0);
  let dataQualityExcludedInvoiceCount = 0;

  for (const invoice of invoices) {
    const basisDate = invoice.dueDate ?? invoice.actualIssueDate;
    if (!basisDate) continue;
    const remaining = new Prisma.Decimal(invoice.amount).minus(paidMap.get(invoice.id) ?? 0);
    if (remaining.lessThanOrEqualTo(0.01)) continue;
    if (asOf.getTime() < new Date(basisDate).getTime()) continue;
    if (dqMap.get(invoice.id)?.length) {
      dataQualityExcludedAmount = dataQualityExcludedAmount.plus(remaining);
      dataQualityExcludedInvoiceCount += 1;
      continue;
    }
    const days = daysBetween(asOf, new Date(basisDate));
    const bucket = bucketOf(days);
    const key = bucket === "0-30" ? "0-30" : bucket === "31-60" ? "31-60" : bucket === "61-90" ? "61-90" : "90+";
    empty.buckets[key] = round2(new Prisma.Decimal(empty.buckets[key]).plus(remaining));
    const customer = customerMap.get(invoice.customerId) ?? {
      name: invoice.customerName,
      total: new Prisma.Decimal(0),
      over90: new Prisma.Decimal(0),
      count: 0
    };
    customer.total = customer.total.plus(remaining);
    if (key === "90+") customer.over90 = customer.over90.plus(remaining);
    customer.count += 1;
    customerMap.set(invoice.customerId, customer);
  }

  empty.totalReceivable = round2(
    new Prisma.Decimal(empty.buckets["0-30"])
      .plus(empty.buckets["31-60"])
      .plus(empty.buckets["61-90"])
      .plus(empty.buckets["90+"])
  );
  empty.over90Amount = empty.buckets["90+"];
  empty.over90Ratio = empty.totalReceivable > 0
    ? round2(new Prisma.Decimal(empty.over90Amount).div(empty.totalReceivable).mul(100))
    : 0;
  empty.dataQualityExcludedAmount = round2(dataQualityExcludedAmount);
  empty.dataQualityExcludedInvoiceCount = dataQualityExcludedInvoiceCount;
  empty.customers = [...customerMap.entries()].map(([key, row]) => ({
    key,
    name: row.name,
    totalReceivable: round2(row.total),
    over90Amount: round2(row.over90),
    invoiceCount: row.count
  })).sort((a, b) => b.totalReceivable - a.totalReceivable || a.name.localeCompare(b.name, "zh-CN"));
  return empty;
}

// 4. Top 客户（按合同额 / 回款额）
// 实现:用 groupBy by customerId 一次拿全部客户的合同/开票/回款汇总,
// 把 1 + N×4 的 N+1 拍平为常数次(4)查询。
// range 可选:不传则全量,传则按 signDate / actualIssueDate / receivedAt 同时过滤。
export async function getTopCustomers(user: SessionUser, metric: "contract" | "payment" = "contract", limit = 10, range?: DateRange) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const signWhere = { deletedAt: null, status: { in: ["ACTIVE", "CLOSED"] }, isLegacyZeroAmount: false, ...(range ? { signDate: dateWhere(range) } : {}), ...ownerEq(user) };
  const invoiceWhere = { deletedAt: null, status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] }, ...(range ? { actualIssueDate: dateWhere(range, "actualIssueDate") } : {}), ...(ownerViaContract(user) as Prisma.InvoiceWhereInput) };
  const paymentWhere = { deletedAt: null, status: { in: ["CONFIRMED", "RECONCILED"] }, ...(range ? { receivedAt: dateWhere(range, "receivedAt") } : {}), ...(ownerViaContract(user) as Prisma.PaymentWhereInput) };
  const [customers, contractRows, invoiceRows, paymentRows] = await Promise.all([
    prisma.customer.findMany({
      where: { deletedAt: null, ...ownerEq(user) } as Prisma.CustomerWhereInput,
      select: { id: true, name: true, code: true, scale: true, customerType: true }
    }),
    prisma.contract.groupBy({
      by: ["customerId"],
      where: signWhere as Prisma.ContractWhereInput,
      _sum: { totalAmount: true },
      _count: { _all: true }
    }),
    prisma.invoice.groupBy({
      by: ["customerId"],
      where: invoiceWhere,
      _sum: { amount: true }
    }),
    prisma.payment.groupBy({
      by: ["customerId"],
      where: paymentWhere,
      _sum: { amount: true }
    })
  ]);
  const contractByCustomer = new Map(contractRows.map((r) => [r.customerId, r]));
  const invoiceByCustomer = new Map(invoiceRows.map((r) => [r.customerId, Number(r._sum.amount ?? 0)]));
  const paymentByCustomer = new Map(paymentRows.map((r) => [r.customerId, Number(r._sum.amount ?? 0)]));

  const result = customers
    .map((c) => {
      const cr = contractByCustomer.get(c.id);
      const total = Number(cr?._sum.totalAmount ?? 0);
      const paymentTotal = paymentByCustomer.get(c.id) ?? 0;
      // 按所选 metric 过滤:合同模式下没有合同额的客户不进榜;
      // 回款模式下没有回款的客户不进榜;但 invoiceTotal 仍然返回,供前端展示
      if (metric === "contract" && total === 0) return null;
      if (metric === "payment" && paymentTotal === 0) return null;
      return {
        id: c.id,
        name: c.name,
        code: c.code,
        scale: c.scale,
        total: round2(total),
        invoiceTotal: round2(invoiceByCustomer.get(c.id) ?? 0),
        paymentTotal: round2(paymentTotal),
        contractCount: cr?._count._all ?? 0
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => (metric === "contract" ? b.total - a.total : b.paymentTotal - a.paymentTotal));
  return result.slice(0, limit);
}

// 5. 业务人员业绩
type PerformanceRow = {
  userId: string;
  name: string;
  employeeNo: string;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
  contractCount: number;
};

async function aggregatePerformance(owners: { id: string; name: string; employeeNo: string }[], range?: DateRange): Promise<PerformanceRow[]> {
  const signWhere = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    ...(range ? { signDate: dateWhere(range) } : {})
  };
  const invoiceWhere = {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    ...(range ? { actualIssueDate: dateWhere(range, "actualIssueDate") } : {})
  };
  const paymentWhere = {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    ...(range ? { receivedAt: dateWhere(range, "receivedAt") } : {})
  };

  // 1) 合同总额 + 合同数:groupBy by ownerUserId 一次拿全
  const ownerIds = owners.map((o) => o.id);
  const [contractRows, invoiceRows, paymentRows] = await Promise.all([
    prisma.contract.groupBy({
      by: ["ownerUserId"],
      where: { ...signWhere, ownerUserId: { in: ownerIds } },
      _sum: { totalAmount: true },
      _count: { _all: true }
    }),
    prisma.invoice.groupBy({
      by: ["contractId"],
      where: { ...invoiceWhere, contract: { ownerUserId: { in: ownerIds } } },
      _sum: { amount: true }
    }),
    prisma.payment.groupBy({
      by: ["contractId"],
      where: { ...paymentWhere, contract: { ownerUserId: { in: ownerIds } } },
      _sum: { amount: true }
    })
  ]);
  // 2) contractId -> ownerUserId 反查,累加到对应 owner
  // 只反查在 ownerIds 内的合同,避免拉取不相关人员的合同(性能 + 内存)
  const contractIds = [...new Set([...invoiceRows.map((r) => r.contractId), ...paymentRows.map((r) => r.contractId)].filter(Boolean) as string[])];
  const contractOwners = contractIds.length > 0
    ? await prisma.contract.findMany({
        where: { id: { in: contractIds }, ownerUserId: { in: ownerIds } },
        select: { id: true, ownerUserId: true }
      })
    : [];
  const contractOwnerMap = new Map(contractOwners.map((c) => [c.id, c.ownerUserId]));

  const sumByOwner = new Map<string, { invoice: Prisma.Decimal; payment: Prisma.Decimal }>();
  for (const r of invoiceRows) {
    const owner = contractOwnerMap.get(r.contractId);
    if (!owner) continue;
    const cur = sumByOwner.get(owner) ?? { invoice: new Prisma.Decimal(0), payment: new Prisma.Decimal(0) };
    cur.invoice = cur.invoice.plus(r._sum.amount ?? 0);
    sumByOwner.set(owner, cur);
  }
  for (const r of paymentRows) {
    const owner = contractOwnerMap.get(r.contractId);
    if (!owner) continue;
    const cur = sumByOwner.get(owner) ?? { invoice: new Prisma.Decimal(0), payment: new Prisma.Decimal(0) };
    cur.payment = cur.payment.plus(r._sum.amount ?? 0);
    sumByOwner.set(owner, cur);
  }

  const out: PerformanceRow[] = owners.map((u) => {
    const cr = contractRows.find((r) => r.ownerUserId === u.id);
    const ip = sumByOwner.get(u.id) ?? { invoice: 0, payment: 0 };
    return {
      userId: u.id,
      name: u.name,
      employeeNo: u.employeeNo,
      contractAmount: round2(new Prisma.Decimal(cr?._sum.totalAmount ?? 0)),
      invoiceAmount: round2(ip.invoice),
      paymentAmount: round2(ip.payment),
      contractCount: cr?._count._all ?? 0
    };
  });
  out.sort((a, b) => b.contractAmount - a.contractAmount);
  return out;
}

export async function getEmployeePerformance(user: SessionUser, targetUserId?: string, range?: DateRange) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  // 受限角色(SALES/EXPERT)：只能看自己,直接 short-circuit (避免下面循环把别人全填 0)
  if (isRowRestricted(user)) {
    return aggregatePerformance(
      [{ id: user.id, name: user.name, employeeNo: user.employeeNo }],
      range
    );
  }
  // 其它角色: 统计所有非系统、非管理员的 ACTIVE 员工 (或指定 targetUserId 单人)
  // - isSystem=false 排除合同状态机等内部用的 system actor
  // - role.code != "ADMIN" 排除管理员 (管理员不背业绩, 不进排行)
  const owners = await prisma.user.findMany({
    where: {
      deletedAt: null,
      status: "ACTIVE",
      isSystem: false,
      role: { code: { not: "ADMIN" } },
      ...(targetUserId ? { id: targetUserId } : {})
    },
    select: { id: true, name: true, employeeNo: true },
    orderBy: { employeeNo: "asc" }
  });
  return aggregatePerformance(owners, range);
}


// 5.1 签约明细（按签约人汇总的合同级明细）
// 用途:员工业绩报表详情页 / 报表中心 PERFORMANCE 报告的"签约明细"小节。
// 字段对应 2026年5月业务明细.pdf 模板:
//   所属区域 | 企业名称 | 服务项目 | 签约人 | 合同金额
// - 按签约人 (signerId) 分组,组内按 signDate 升序排序
// - 每组末尾追加 subtotalWan (万元, 保留 2 位小数) 行,便于 Excel 透视
// - SALES 角色:只能看自己签约的合同
// - range 同时过滤 signDate;signDate 为 null 的合同排除
// - 单租户默认无 MAX_ROWS 限制(业务报表需要全量明细),由调用方按需兜底
export type SignerDetailRow = {
  contractId: string;
  contractNo: string;
  district: string | null;       // 区 (e.g. "余杭区")
  town: string | null;           // 镇街 (e.g. "塘栖镇")
  /** 展示用 "区 镇街" / 仅镇街 / 仅区 / "未填写" */
  region: string;
  customerId: string;
  customerName: string;
  serviceType: string;           // 原始 code
  serviceTypeLabel: string;      // 中文 label
  signerId: string;
  signerName: string;
  signerEmployeeNo: string;
  signDate: string;              // ISO
  totalAmount: number;
};

export type SignerDetailGroup = {
  signerId: string;
  signerName: string;
  signerEmployeeNo: string;
  rows: SignerDetailRow[];
  /** 该签约人合同总额 (元) */
  contractAmount: number;
  /** 万元, 保留 2 位小数 (用于表格右侧小计列) */
  subtotalWan: number;
};

export async function getSignerContractDetail(
  user: SessionUser,
  range?: DateRange
): Promise<SignerDetailGroup[]> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  // 合同查询条件:deletedAt/状态/range + 行级隔离
  // 受限角色(SALES/EXPERT):行级隔离要求 owner/signer 至少匹配一个(因业务上他们既可能是
  // 负责人 [owner] 也可能作为签约人 [signer] 出现, 单一维度会漏);其它角色
  // 走 ownerEq 走 ownerUserId 过滤即可。
  const isRestricted = isRowRestricted(user);
  const where: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    ...(range ? { signDate: dateWhere(range) } : {}),
    ...(isRestricted ? { OR: [{ ownerUserId: user.id }, { signerId: user.id }] } : ownerEq(user)),
  };

  const contracts = await prisma.contract.findMany({
    where,
    select: {
      id: true,
      contractNo: true,
      customerId: true,
      customer: { select: { name: true, district: true, town: true } },
      serviceType: true,
      signerId: true,
      signDate: true,
      totalAmount: true,
      signer: { select: { id: true, name: true, employeeNo: true } }
    },
    orderBy: [{ signerId: "asc" }, { signDate: "asc" }]
  });

  if (contracts.length === 0) return [];

  // 一次性查 serviceType -> 中文 label (含已停用项,内存映射,免 N+1)
  // 优先 Dictionary(category=SERVICE_TYPE) 实时拉,fallback 到 SERVICE_TYPE_MAP 静态表
  const dictRows = await prisma.dictionary.findMany({
    where: { category: "SERVICE_TYPE" },
    select: { code: true, label: true }
  });
  const dictMap = new Map(dictRows.map((d) => [d.code, d.label]));

  // 按签约人分组
  const groups = new Map<string, SignerDetailGroup>();
  for (const c of contracts) {
    const signer = c.signer;
    if (!signer) continue; // 签约人被软删/缺失,跳过
    let g = groups.get(signer.id);
    if (!g) {
      g = {
        signerId: signer.id,
        signerName: signer.name,
        signerEmployeeNo: signer.employeeNo,
        rows: [],
        contractAmount: 0,
        subtotalWan: 0
      };
      groups.set(signer.id, g);
    }
    const district = c.customer?.district ?? null;
    const town = c.customer?.town ?? null;
    const region =
      district && town ? `${district} ${town}` :
      town ? town :
      district ? `${district} (未填镇街)` :
      "未填写";
    const amount = round2(c.totalAmount);
    const svcCode = c.serviceType;
    const svcLabel = dictMap.get(svcCode) ?? SERVICE_TYPE_MAP[svcCode] ?? svcCode;
    g.rows.push({
      contractId: c.id,
      contractNo: c.contractNo,
      district,
      town,
      region,
      customerId: c.customerId,
      customerName: c.customer?.name ?? "",
      serviceType: svcCode,
      serviceTypeLabel: svcLabel,
      signerId: signer.id,
      signerName: signer.name,
      signerEmployeeNo: signer.employeeNo,
      signDate: c.signDate.toISOString(),
      totalAmount: amount
    });
    g.contractAmount = round2(new Prisma.Decimal(g.contractAmount).plus(amount));
  }

  // 排序:签约人按 employeeNo 升序(对齐 PDF 手填习惯),同组内按 signDate 已在 SQL 排好
  const out = Array.from(groups.values()).map((g) => ({
    ...g,
    subtotalWan: round2(g.contractAmount / 10_000)
  }));
  out.sort((a, b) => a.signerEmployeeNo.localeCompare(b.signerEmployeeNo, "zh-CN"));
  return out;
}

/**
 * 5.2 签约人业绩汇总（与签约明细同口径，按签约人聚合）
 *
 * 用途：员工业绩报表的"员工业绩汇总"区块。
 * 与 getEmployeePerformance 的区别：
 *   - getEmployeePerformance: 按 ownerUserId（负责人/业务人员）聚合
 *   - getSignerSummary:       按 signerId（签约人）聚合 — 跟签约明细同维度，
 *     同一张报表里"汇总"和"明细"是同一个人，逻辑自洽。
 *
 * 字段：签约人/工号/合同数/合同额/已开票额/已回款额，与原 getEmployeePerformance 同结构。
 * SALES 角色：只看自己作为签约人的合同。
 */
export type SignerSummaryRow = {
  userId: string;        // 签约人 userId（兼容原 aggregatePerformance 字段名）
  name: string;
  employeeNo: string;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export async function getSignerSummary(
  user: SessionUser,
  range?: DateRange
): Promise<SignerSummaryRow[]> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  // 拉该 range 内所有 ACTIVE/CLOSED 合同，按 signerId 聚合
  const isRestricted = isRowRestricted(user);
  const contractWhere: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    ...(range ? { signDate: dateWhere(range) } : {}),
    ...(isRestricted
      ? { OR: [{ ownerUserId: user.id }, { signerId: user.id }] }
      : ownerEq(user)),
  };
  const contracts = await prisma.contract.findMany({
    where: contractWhere,
    select: {
      id: true,
      ownerUserId: true,
      signerId: true,
      totalAmount: true,
    },
  });
  if (contracts.length === 0) return [];
  // 拉已开票(含 RED_FLUSHED, 红冲对净 0) invoice / CONFIRMED+RECONCILED payment, 按 contractId 聚合
  const contractIds = contracts.map((c) => c.id);
  const invoiceWhere: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    contractId: { in: contractIds },
    ...(range ? { actualIssueDate: dateWhere(range, "actualIssueDate") } : {}),
  };
  const paymentWhere: Prisma.PaymentWhereInput = {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    contractId: { in: contractIds },
    ...(range ? { receivedAt: dateWhere(range, "receivedAt") } : {}),
  };
  const [invoiceRows, paymentRows, signers] = await Promise.all([
    prisma.invoice.groupBy({ by: ["contractId"], where: invoiceWhere, _sum: { amount: true } }),
    prisma.payment.groupBy({ by: ["contractId"], where: paymentWhere, _sum: { amount: true } }),
    prisma.user.findMany({
      where: { id: { in: [...new Set(contracts.map((c) => c.signerId))] } },
      select: { id: true, name: true, employeeNo: true },
    }),
  ]);
  const invoiceByContract = new Map(invoiceRows.map((r) => [r.contractId, Number(r._sum.amount ?? 0)]));
  const paymentByContract = new Map(paymentRows.map((r) => [r.contractId, Number(r._sum.amount ?? 0)]));
  const signerMap = new Map(signers.map((s) => [s.id, s]));

  // 按 signerId 累加
  const out = new Map<string, SignerSummaryRow>();
  for (const c of contracts) {
    const signer = signerMap.get(c.signerId);
    if (!signer) continue;
    let row = out.get(signer.id);
    if (!row) {
      row = {
        userId: signer.id,
        name: signer.name,
        employeeNo: signer.employeeNo,
        contractCount: 0,
        contractAmount: 0,
        invoiceAmount: 0,
        paymentAmount: 0,
      };
      out.set(signer.id, row);
    }
    row.contractCount += 1;
    row.contractAmount = round2(new Prisma.Decimal(row.contractAmount).plus(c.totalAmount));
    row.invoiceAmount = round2(new Prisma.Decimal(row.invoiceAmount).plus(invoiceByContract.get(c.id) ?? 0));
    row.paymentAmount = round2(new Prisma.Decimal(row.paymentAmount).plus(paymentByContract.get(c.id) ?? 0));
  }
  return Array.from(out.values()).sort((a, b) => b.contractAmount - a.contractAmount);
}

// 6. 客户分布
export async function getCustomerDistribution(user: SessionUser) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const customerWhere = { deletedAt: null, ...ownerEq(user) } as Prisma.CustomerWhereInput;
  const [byScale, byType] = await Promise.all([
    prisma.customer.groupBy({ by: ["scale"], where: customerWhere, _count: { _all: true } }),
    prisma.customer.groupBy({ by: ["customerType"], where: customerWhere, _count: { _all: true } })
  ]);
  return {
    byScale: byScale.map((x) => ({ key: x.scale, count: x._count._all })),
    byType: byType.map((x) => ({ key: x.customerType, count: x._count._all }))
  };
}

// 7. 按客户所在区域（镇街）汇总合同 / 开票 / 回款
// 实现参考 getTopCustomers:4 次常数查询（customers + contracts/invoices/payments 各自的 groupBy by customerId),
// 用 Map<customerId, town> 反查定位区域,JS 端按 region 桶累加。无合同/开票/回款的客户不进榜。
// - region 粒度固定为 Customer.town；town 为 null 的客户聚合到 "未填写" 一行,排最末
// - SALES 角色行级隔离:customers/contracts 走 ownerEq, invoices/payments 走 ownerViaContract
// - range 同时作用于 signDate / actualIssueDate / receivedAt, 语义与 getOverview 一致
export type RegionStatRow = {
  /** 用于界面展示:district+town 拼接,district 缺失时回退到 town */
  region: string;
  /** 标量字段供下钻到客户列表 */
  district: string | null;
  town: string | null;
  customerCount: number;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
  invoiceRate: number;
  paymentRate: number;
  unpaidAmount: number;
};

export async function getRegionStatistics(user: SessionUser, range?: DateRange): Promise<RegionStatRow[]> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const customerWhere = { deletedAt: null, ...ownerEq(user) } as Prisma.CustomerWhereInput;
  const signWhere = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    ...(range ? { signDate: dateWhere(range) } : {}),
    ...ownerEq(user)
  } as Prisma.ContractWhereInput;
  const invoiceWhere = {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    ...(range ? { actualIssueDate: dateWhere(range, "actualIssueDate") } : {}),
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
  const paymentWhere = {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    ...(range ? { receivedAt: dateWhere(range, "receivedAt") } : {}),
    ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
  };

  const [customers, contractRows, invoiceRows, paymentRows] = await Promise.all([
    prisma.customer.findMany({ where: customerWhere, select: { id: true, district: true, town: true } }),
    prisma.contract.groupBy({
      by: ["customerId"],
      where: signWhere,
      _sum: { totalAmount: true },
      _count: { _all: true }
    }),
    prisma.invoice.groupBy({ by: ["customerId"], where: invoiceWhere, _sum: { amount: true } }),
    prisma.payment.groupBy({ by: ["customerId"], where: paymentWhere, _sum: { amount: true } })
  ]);

  const regionOf = new Map<string, { district: string | null; town: string | null }>();
  for (const c of customers) regionOf.set(c.id, { district: c.district, town: c.town });

  type Bucket = {
    district: string | null;
    town: string | null;
    customers: Set<string>;
    contractCount: number;
    contractAmount: number;
    invoiceAmount: number;
    paymentAmount: number;
  };
  // 按 district+town 双字段分桶,避免跨区同名镇街被合并到一行
  const buckets = new Map<string, Bucket>();
  const keyOf = (district: string | null, town: string | null) => `${district ?? ""}|${town ?? ""}`;
  const getOrCreate = (district: string | null, town: string | null): Bucket => {
    const key = keyOf(district, town);
    let b = buckets.get(key);
    if (!b) {
      b = { district, town, customers: new Set(), contractCount: 0, contractAmount: 0, invoiceAmount: 0, paymentAmount: 0 };
      buckets.set(key, b);
    }
    return b;
  };

  for (const r of contractRows) {
    const reg = regionOf.get(r.customerId);
    if (!reg) continue;
    const b = getOrCreate(reg.district, reg.town);
    b.contractCount += r._count._all;
    b.contractAmount = round2(new Prisma.Decimal(b.contractAmount).plus(r._sum.totalAmount ?? 0));
    b.customers.add(r.customerId);
  }
  for (const r of invoiceRows) {
    const reg = regionOf.get(r.customerId);
    if (!reg) continue;
    const b = getOrCreate(reg.district, reg.town);
    b.invoiceAmount = round2(new Prisma.Decimal(b.invoiceAmount).plus(r._sum.amount ?? 0));
    b.customers.add(r.customerId);
  }
  for (const r of paymentRows) {
    const reg = regionOf.get(r.customerId);
    if (!reg) continue;
    const b = getOrCreate(reg.district, reg.town);
    b.paymentAmount = round2(new Prisma.Decimal(b.paymentAmount).plus(r._sum.amount ?? 0));
    b.customers.add(r.customerId);
  }

  const rows: RegionStatRow[] = Array.from(buckets.values()).map((b) => {
    const contract = round2(b.contractAmount);
    const invoice = round2(b.invoiceAmount);
    const payment = round2(b.paymentAmount);
    const unpaid = round2(new Prisma.Decimal(invoice).minus(payment).greaterThan(0) ? new Prisma.Decimal(invoice).minus(payment) : 0);
    // 显示名:都填 -> "区 镇街";只填 town -> "镇街";只填 district -> "区(未填镇街)";都没 -> "未填写"
    const region =
      b.district && b.town ? `${b.district} ${b.town}` :
      b.town ? b.town :
      b.district ? `${b.district} (未填镇街)` :
      "未填写";
    return {
      region,
      district: b.district,
      town: b.town,
      customerCount: b.customers.size,
      contractCount: b.contractCount,
      contractAmount: contract,
      invoiceAmount: invoice,
      paymentAmount: payment,
      invoiceRate: contract > 0 ? round2(new Prisma.Decimal(invoice).div(contract).mul(100)) : 0,
      paymentRate: invoice > 0 ? round2(new Prisma.Decimal(payment).div(invoice).mul(100)) : 0,
      unpaidAmount: unpaid
    };
  });
  // district+town 都为空的"未填写"行排最末, 其余按合同额降序
  rows.sort((a, b) => {
    const aUnfilled = !a.district && !a.town;
    const bUnfilled = !b.district && !b.town;
    if (aUnfilled && !bUnfilled) return 1;
    if (!aUnfilled && bUnfilled) return -1;
    return b.contractAmount - a.contractAmount;
  });
  return rows;
}

// =====================================================
// 8. 统一业绩排行 (owner / signer / region 三维度)
// =====================================================
// 用途:统计模块「业绩排行 / 区域排行」共用同一数据源与统一行结构,前端一个表格/柱状图
// 组件即可渲染三个维度;各维度口径与既有服务完全一致 (owner=getEmployeePerformance /
// signer=getSignerSummary / region=getRegionStatistics),行级隔离在子服务内已处理:
//   - SALES/EXPERT (受限角色):owner 只看自己;signer 沿用 "owner 或签签人是我" 的
//     OR 口径;region 沿用 ownerEq/ownerViaContract 口径 → 排行数据天然被隔离。
// metric 指定排序键 (默认合同额),rank 从 1 起按降序打榜。
export type RankingDimension = "owner" | "signer" | "region";

export type PerformanceRankingRow = {
  /** 名次 (1 起) */
  rank: number;
  /** 唯一键:owner/signer 为 userId,region 为区域展示名 */
  key: string;
  /** 员工姓名 / 区域展示名 */
  name: string;
  employeeNo?: string | null;
  /** region 维度才有 */
  region?: string | null;
  district?: string | null;
  town?: string | null;
  customerCount?: number;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
  /** 开票率 % (contract=0 时为 0) */
  invoiceRate: number;
  /** 回款率 % (invoice=0 时为 0) */
  paymentRate: number;
  /** max(0, invoice - payment) */
  unpaidAmount: number;
};

/** 计算开票率 / 回款率 / 未回款,与 getRegionStatistics 同口径 */
function computeRowRates(contractAmount: number, invoiceAmount: number, paymentAmount: number): {
  invoiceRate: number;
  paymentRate: number;
  unpaidAmount: number;
} {
  const unpaid = new Prisma.Decimal(invoiceAmount).minus(paymentAmount);
  return {
    invoiceRate: contractAmount > 0 ? round2(new Prisma.Decimal(invoiceAmount).div(contractAmount).mul(100)) : 0,
    paymentRate: invoiceAmount > 0 ? round2(new Prisma.Decimal(paymentAmount).div(invoiceAmount).mul(100)) : 0,
    unpaidAmount: unpaid.greaterThan(0) ? round2(unpaid) : 0
  };
}

export async function getPerformanceRanking(
  user: SessionUser,
  dimension: RankingDimension = "owner",
  range?: DateRange,
  limit = 20
): Promise<PerformanceRankingRow[]> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);

  let rows: PerformanceRankingRow[];
  if (dimension === "region") {
    const regions = await getRegionStatistics(user, range);
    rows = regions.map((r) => ({
      rank: 0, // 排序后统一回填
      key: r.region,
      name: r.region,
      region: r.region,
      district: r.district,
      town: r.town,
      customerCount: r.customerCount,
      contractCount: r.contractCount,
      contractAmount: r.contractAmount,
      invoiceAmount: r.invoiceAmount,
      paymentAmount: r.paymentAmount,
      invoiceRate: r.invoiceRate,
      paymentRate: r.paymentRate,
      unpaidAmount: r.unpaidAmount
    }));
  } else if (dimension === "signer") {
    const signers = await getSignerSummary(user, range);
    rows = signers.map((r) => {
      const rates = computeRowRates(r.contractAmount, r.invoiceAmount, r.paymentAmount);
      return {
        rank: 0,
        key: r.userId,
        name: r.name,
        employeeNo: r.employeeNo,
        contractCount: r.contractCount,
        contractAmount: r.contractAmount,
        invoiceAmount: r.invoiceAmount,
        paymentAmount: r.paymentAmount,
        ...rates
      };
    });
  } else {
    const owners = await getEmployeePerformance(user, undefined, range);
    rows = owners.map((r) => {
      const rates = computeRowRates(r.contractAmount, r.invoiceAmount, r.paymentAmount);
      return {
        rank: 0,
        key: r.userId,
        name: r.name,
        employeeNo: r.employeeNo,
        contractCount: r.contractCount,
        contractAmount: r.contractAmount,
        invoiceAmount: r.invoiceAmount,
        paymentAmount: r.paymentAmount,
        ...rates
      };
    });
  }

  // 按合同额降序打榜 (与各维度服务默认排序一致),截断到 limit
  rows.sort((a, b) => b.contractAmount - a.contractAmount);
  return rows.slice(0, Math.max(1, limit)).map((r, i) => ({ ...r, rank: i + 1 }));
}

// 业绩排行导出 - 业务明细 (合同级)
// 与 getPerformanceRanking 同维度同口径,供导出 xlsx 的第二个 sheet 使用:
//   - owner/signer 维度按员工分组, region 维度按客户区域分组
//   - 合同过滤口径对齐各维度排行服务: owner/region 排除 isLegacyZeroAmount
//     (aggregatePerformance / getRegionStatistics), signer 维度与 getSignerSummary
//     历史口径一致不排除 (改动会破坏排行与明细对账)
//   - 行级隔离与 getSignerContractDetail 一致 (受限角色 owner/signer 任一匹配)
//   - 组排序与排行表一致: 合同额降序, 平手按工号/区域名 zh-CN
export type PerformanceDetailRow = {
  contractId: string;
  contractNo: string;
  region: string;              // 展示用 "区 镇街" / 仅镇街 / 仅区 / "未填写"
  customerName: string;
  serviceTypeLabel: string;    // 中文 label
  ownerName: string;           // 负责人
  signerName: string;          // 签约人
  signDate: string;            // ISO
  totalAmount: number;
};

export type PerformanceDetailGroup = {
  key: string;                 // 分组键: userId (owner/signer) 或区域名 (region)
  label: string;               // 组标题: 员工姓名或区域名
  employeeNo: string;          // owner/signer 维度有值, region 维度为 ""
  rows: PerformanceDetailRow[];
  contractAmount: number;      // 组内合同额小计
};

export async function getPerformanceContractDetail(
  user: SessionUser,
  dimension: RankingDimension = "owner",
  range?: DateRange
): Promise<PerformanceDetailGroup[]> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const isRestricted = isRowRestricted(user);
  const where: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    ...(dimension === "signer" ? {} : { isLegacyZeroAmount: false }),
    ...(range ? { signDate: dateWhere(range) } : {}),
    ...(isRestricted ? { OR: [{ ownerUserId: user.id }, { signerId: user.id }] } : ownerEq(user)),
  };

  const contracts = await prisma.contract.findMany({
    where,
    select: {
      id: true,
      contractNo: true,
      customerName: true,
      serviceType: true,
      signDate: true,
      totalAmount: true,
      customer: { select: { district: true, town: true } },
      owner: { select: { id: true, name: true, employeeNo: true } },
      signer: { select: { id: true, name: true, employeeNo: true } }
    },
    orderBy: [{ signDate: "asc" }]
  });
  if (contracts.length === 0) return [];

  // serviceType -> 中文 label (含已停用项, 内存映射, 免 N+1), 与 getSignerContractDetail 同款
  const dictRows = await prisma.dictionary.findMany({
    where: { category: "SERVICE_TYPE" },
    select: { code: true, label: true }
  });
  const dictMap = new Map(dictRows.map((d) => [d.code, d.label]));

  const groups = new Map<string, PerformanceDetailGroup>();
  for (const c of contracts) {
    const district = c.customer?.district ?? null;
    const town = c.customer?.town ?? null;
    const region =
      district && town ? `${district} ${town}` :
      town ? town :
      district ? `${district} (未填镇街)` :
      "未填写";
    const row: PerformanceDetailRow = {
      contractId: c.id,
      contractNo: c.contractNo,
      region,
      customerName: c.customerName,
      serviceTypeLabel: dictMap.get(c.serviceType) ?? SERVICE_TYPE_MAP[c.serviceType] ?? c.serviceType,
      ownerName: c.owner?.name ?? "",
      signerName: c.signer?.name ?? "",
      signDate: c.signDate.toISOString(),
      totalAmount: round2(c.totalAmount)
    };

    let key: string, label: string, employeeNo: string;
    if (dimension === "region") {
      key = region; label = region; employeeNo = "";
    } else if (dimension === "signer") {
      if (!c.signer) continue; // 签约人被软删/缺失, 跳过
      key = c.signer.id; label = c.signer.name; employeeNo = c.signer.employeeNo;
    } else {
      if (!c.owner) continue;
      key = c.owner.id; label = c.owner.name; employeeNo = c.owner.employeeNo;
    }
    let g = groups.get(key);
    if (!g) {
      g = { key, label, employeeNo, rows: [], contractAmount: 0 };
      groups.set(key, g);
    }
    g.rows.push(row);
    g.contractAmount = round2(new Prisma.Decimal(g.contractAmount).plus(row.totalAmount));
  }

  return Array.from(groups.values()).sort((a, b) =>
    b.contractAmount - a.contractAmount ||
    (a.employeeNo || a.label).localeCompare(b.employeeNo || b.label, "zh-CN")
  );
}

function round2(v: number | Prisma.Decimal): number {
  return new Prisma.Decimal(v).toDecimalPlaces(2).toNumber();
}
