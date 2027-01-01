/**
 * 发票有效已收统一口径（纯 Decimal reducer + 注入式 DB helper，本文件不 import Prisma 单例，避免循环依赖）。
 *
 * 核心不变量（只对 status IN ('CONFIRMED','RECONCILED') 且 deletedAt IS NULL 的 Payment 计已收，由 DB helper 过滤）：
 *   - P 有 PaymentAllocation 行：贡献完全由各 allocation 行决定，P.invoiceId 被忽略；
 *   - P 没有 allocation 行且 P.invoiceId 非空：回退对 P.invoiceId 贡献 P.amount。
 * 合同实收 R-12 不在这里计算（仍按合同下 Payment 总额，未分配余额也属于合同现金）。
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { manualPlannedPaymentWhere } from "@/lib/payment/policy";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";

export const PAID_PAYMENT_STATUSES = ["CONFIRMED", "RECONCILED"] as const;

export type DecimalLike = Prisma.Decimal.Value;
export type EffectivePaidPaymentLike = {
  invoiceId: string | null;
  amount: DecimalLike;
  /** 必须是该回款**完整未过滤**的 allocations 列表，否则 length 判断会误判回退模式！ */
  allocations: ReadonlyArray<{ invoiceId: string; amount: DecimalLike }>;
};

/** 历史已收截止条件，精确对应 COALESCE(confirmedAt, receivedAt) <= cutoff。 */
export function paymentPaidCutoffWhere(cutoff: Date): Prisma.PaymentWhereInput {
  return {
    OR: [
      { confirmedAt: { lte: cutoff } },
      { AND: [{ confirmedAt: null }, { receivedAt: { lte: cutoff } }] },
    ],
  };
}

/** 先按整笔回款决定分摊/回退模式，再逐笔输出有效贡献，避免部分过滤导致双算。 */
export function forEachEffectivePaymentContribution(
  payment: EffectivePaidPaymentLike,
  visit: (invoiceId: string, amount: Prisma.Decimal) => void,
): void {
  const add = (invoiceId: string, value: DecimalLike) => {
    const amount = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value.toString());
    if (!amount.isFinite() || amount.isZero()) return;
    visit(invoiceId, amount);
  };
  if (payment.allocations.length > 0) {
    for (const allocation of payment.allocations) add(allocation.invoiceId, allocation.amount);
  } else if (payment.invoiceId) {
    add(payment.invoiceId, payment.amount);
  }
}

/**
 * 纯内存有效已收聚合（也可用于已加载 payments+完整 allocations 的账龄计算）。
 * 返回每个有贡献发票的 Decimal 汇总；targetInvoiceIds 过滤发生在“分摊 vs 回退”模式判断之后。
 */
export function computeEffectivePaidMap(
  payments: readonly EffectivePaidPaymentLike[],
  targetInvoiceIds?: readonly string[],
): Map<string, Prisma.Decimal> {
  const targetSet = targetInvoiceIds ? new Set(targetInvoiceIds) : null;
  const out = new Map<string, Prisma.Decimal>();
  const add = (invoiceId: string, amount: Prisma.Decimal) => {
    if (targetSet && !targetSet.has(invoiceId)) return;
    out.set(invoiceId, (out.get(invoiceId) ?? new Prisma.Decimal(0)).plus(amount));
  };
  for (const p of payments) {
    forEachEffectivePaymentContribution(p, add);
  }
  return out;
}

type DbClient = Prisma.TransactionClient | PrismaClient;

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/**
 * 批量读取目标发票的有效已收。
 * 注意：where 只筛“可能涉及目标发票的回款”，嵌套 select allocations 绝不加 where 过滤，
 * 保证 computeEffectivePaidMap 看到的是完整 allocations 列表（否则部分分摊会误触发全额回退双算）。
 */
export async function getEffectivePaidByInvoiceIds(
  db: DbClient,
  invoiceIds: readonly string[],
  opts?: { excludePaymentId?: string; receivedAtLte?: Date; confirmedOrReceivedLte?: Date },
): Promise<Map<string, Prisma.Decimal>> {
  const ids = uniqueIds(invoiceIds);
  if (ids.length === 0) return new Map();
  const cutoffClauses: Prisma.PaymentWhereInput[] = [];
  if (opts?.receivedAtLte) cutoffClauses.push({ receivedAt: { lte: opts.receivedAtLte } });
  if (opts?.confirmedOrReceivedLte) cutoffClauses.push(paymentPaidCutoffWhere(opts.confirmedOrReceivedLte));
  const payments = await db.payment.findMany({
    where: {
      status: { in: [...PAID_PAYMENT_STATUSES] },
      deletedAt: null,
      ...(opts?.excludePaymentId ? { id: { not: opts.excludePaymentId } } : {}),
      ...(cutoffClauses.length > 0 ? { AND: cutoffClauses } : {}),
      OR: [
        { invoiceId: { in: ids } },
        { allocations: { some: { invoiceId: { in: ids } } } },
      ],
    },
    select: {
      invoiceId: true,
      amount: true,
      allocations: { select: { invoiceId: true, amount: true } },
    },
  });
  return computeEffectivePaidMap(payments, ids);
}

export async function getEffectivePaidForInvoice(
  db: DbClient,
  invoiceId: string,
): Promise<Prisma.Decimal> {
  const map = await getEffectivePaidByInvoiceIds(db, [invoiceId]);
  return map.get(invoiceId) ?? new Prisma.Decimal(0);
}

/** 手工在途 PLANNED 占用（不占分摊行，始终按 Payment.invoiceId 归属，排除系统预建计划）。 */
export async function getManualPlannedByInvoiceIds(
  db: DbClient,
  invoiceIds: readonly string[],
): Promise<Map<string, Prisma.Decimal>> {
  const ids = uniqueIds(invoiceIds);
  if (ids.length === 0) return new Map();
  const rows = await db.payment.groupBy({
    by: ["invoiceId"],
    where: {
      invoiceId: { in: ids },
      deletedAt: null,
      ...manualPlannedPaymentWhere(),
    },
    _sum: { amount: true },
  });
  const out = new Map<string, Prisma.Decimal>();
  for (const row of rows) {
    if (row.invoiceId) out.set(row.invoiceId, new Prisma.Decimal(row._sum.amount?.toString() ?? "0"));
  }
  return out;
}

/** 新回款可登记口径的已占用 = 有效已收（分摊口径） + 手工在途 PLANNED。 */
export async function getInvoiceOccupiedByInvoiceIds(
  db: DbClient,
  invoiceIds: readonly string[],
): Promise<Map<string, Prisma.Decimal>> {
  const ids = uniqueIds(invoiceIds);
  const [paidMap, manualMap] = await Promise.all([
    getEffectivePaidByInvoiceIds(db, ids),
    getManualPlannedByInvoiceIds(db, ids),
  ]);
  const out = new Map<string, Prisma.Decimal>();
  for (const id of ids) {
    out.set(id, (paidMap.get(id) ?? new Prisma.Decimal(0)).plus(manualMap.get(id) ?? new Prisma.Decimal(0)));
  }
  return out;
}

/**
 * R-11 发票累计实收上限检查（排除 excludePaymentId 后的现有有效已收 + 本笔拟贡献 ≤ 发票金额 + MONEY_TOLERANCE）。
 * 只检查 invoiceIdsToCheck 中的发票；发票是否存在/状态是否允许由调用方业务校验先行负责。
 */
export async function assertInvoicePaidLimitInTx(
  tx: Prisma.TransactionClient,
  opts: {
    excludePaymentId: string;
    proposed: EffectivePaidPaymentLike;
    invoiceIdsToCheck: readonly string[];
  },
): Promise<void> {
  const ids = uniqueIds(opts.invoiceIdsToCheck);
  if (ids.length === 0) return;
  const proposedMap = computeEffectivePaidMap([opts.proposed]);
  const [otherPaidMap, invoices] = await Promise.all([
    getEffectivePaidByInvoiceIds(tx, ids, { excludePaymentId: opts.excludePaymentId }),
    tx.invoice.findMany({
      where: { id: { in: ids } },
      select: { id: true, invoiceNo: true, applicationNo: true, amount: true },
    }),
  ]);
  for (const inv of invoices) {
    const other = otherPaidMap.get(inv.id) ?? new Prisma.Decimal(0);
    const proposed = proposedMap.get(inv.id) ?? new Prisma.Decimal(0);
    const total = other.plus(proposed);
    if (total.greaterThan(inv.amount.plus(MONEY_TOLERANCE))) {
      const label = inv.invoiceNo || inv.applicationNo;
      throw new ApiError(
        ERROR_CODES.PAYMENT_OVER_INVOICE,
        `该发票累计回款将超过发票金额（发票 ${label}，计入后 ¥${total.toFixed(2)} > 上限 ¥${inv.amount.toFixed(2)}）`,
        422,
      );
    }
  }
}

export function collectSortedInvoiceIds(
  ...lists: ReadonlyArray<ReadonlyArray<string | null | undefined>>
): string[] {
  const set = new Set<string>();
  for (const list of lists) {
    for (const id of list) {
      if (typeof id === "string" && id.length > 0) set.add(id);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}
/** 按 id 字典序逐行锁 Invoice（避免并发批次以不同顺序锁多票造成死锁）。 */
export async function lockInvoicesSortedForUpdate(
  tx: Prisma.TransactionClient,
  invoiceIds: readonly string[],
): Promise<void> {
  for (const id of collectSortedInvoiceIds(invoiceIds)) {
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE`;
  }
}
/**
 * 通用回款资金作用域行锁（严格顺序：Contract → Invoice 按 id 排序（含当前分摊票与 invoiceId 并集）→ Payment）。
 * 合同锁持有期间，所有经 replacePaymentAllocations 的分摊写入都无法并发改动该合同下 allocation 集，
 * 因而这里在 Contract 锁内读取的并集即完整锁集合。返回受影响发票 id 有序列表。
 */
export async function lockPaymentInvoiceScopeInTx(
  tx: Prisma.TransactionClient,
  info: { id: string; contractId: string; invoiceId: string | null },
): Promise<string[]> {
  await tx.$queryRaw`SELECT "id" FROM "Contract" WHERE "id" = ${info.contractId} FOR UPDATE`;
  const allocRows = await tx.paymentAllocation.findMany({
    where: { paymentId: info.id },
    select: { invoiceId: true },
  });
  const invoiceIds = collectSortedInvoiceIds(
    [info.invoiceId],
    allocRows.map((r) => r.invoiceId),
  );
  await lockInvoicesSortedForUpdate(tx, invoiceIds);
  await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${info.id} FOR UPDATE`;
  return invoiceIds;
}
