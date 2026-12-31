// 定时任务入口：runAllJobs 委托注册表执行；contractExpiringJob / invoiceOverdueJob 供注册表与兼容调用使用
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { emit } from "@/server/events/bus";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import { businessDayDiff, businessIsoDate, startOfBusinessDay } from "@/lib/shared/business-date";
import { isContractPastEnd } from "@/lib/contract/schedule";
import { getOpenAgingExcludedIssues } from "@/server/services/invoice/data-quality";

/**
 * 单个 job 一次执行的统计。
 * - created:产生副作用的条数(发了几条消息/建了几个实例)
 * - scanned:扫描的候选数
 * - updated:就地更新的条数(如状态重算写库的);非所有 job 都有,允许 undefined
 */
export type JobResult = {
  job: string;
  created: number;
  scanned: number;
  updated?: number;
  durationMs: number;
  /** 失败时的错误信息；成功时不存在 */
  error?: string;
  /** 因最小间隔节流或并发执行中等原因跳过 */
  skipped?: boolean;
};

// cron 任务的去重查询都按 "今日 (type + entityId + receiverUserId)" 维度
// 返回的 entityId 集合供调用方在 JS 里做 O(1) 查表
const todayStart = (now: Date) => startOfBusinessDay(now);

export async function runAllJobs(
  now = new Date(),
  opts?: { triggerType?: "CRON" | "MANUAL"; actorId?: string }
): Promise<JobResult[]> {
  const { runAllJobsViaRegistry } = await import("@/server/jobs/run-all");
  return runAllJobsViaRegistry({
    now,
    triggerType: opts?.triggerType ?? "CRON",
    ...(opts?.actorId ? { actorId: opts.actorId } : {}),
  });
}

// CONTRACT_EXPIRING: endDate - 配置档位(默认 30/7/1) 天，每天扫一次
// 去重按 (type + entityId + receiverUserId + 今日),一次 findMany 拿所有"今天已发"的合同 owner 集合
export async function contractExpiringJob(now: Date, admins?: { id: string }[]): Promise<JobResult> {
  await ensureConfigFresh();
  const t0 = Date.now();
  const targets = getConfig<number[]>("contract.expireRemindDays");
  const adminList = admins ?? await prisma.user.findMany({ where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE", isSystem: false }, select: { id: true } });
  const adminIds = adminList.map((a) => a.id);
  const today = todayStart(now);
  const dayKey = businessIsoDate(now).replace(/-/g, "");

  let created = 0;
  let scanned = 0;
  for (const days of targets) {
    // 按东八区业务日窗口匹配 endDate，避免服务器 TZ 漂移与本地零点时间戳错位
    const target = new Date(today.getTime() + days * 86_400_000);
    const dayEnd = new Date(target.getTime() + 86_400_000);
    const candidates = await prisma.contract.findMany({
      where: {
        status: "ACTIVE",
        deletedAt: null,
        endDate: { gte: target, lt: dayEnd }
      },
      select: { id: true, contractNo: true, endDate: true, ownerUserId: true }
    });
    scanned += candidates.length;
    if (candidates.length === 0) continue;

    // 按东八区今日去重（不按 receiver 过滤，避免 owner 退订导致管理员消息被漏判而重复广播）
    const candidateIds = new Set(candidates.map((c) => c.id));
    const alreadySent = await prisma.message.findMany({
      where: {
        type: "CONTRACT_EXPIRING",
        createdAt: { gte: today }
      },
      select: { receiverUserId: true, link: true }
    });
    const sentSet = new Set(
      alreadySent
        .map((m) => {
          const link = m.link as { id?: string } | null;
          return link?.id && candidateIds.has(link.id) ? link.id : null;
        })
        .filter((k): k is string => k !== null)
    );

    for (const c of candidates) {
      if (sentSet.has(c.id)) continue;
      const inserted = await emit(prisma, {
        type: "CONTRACT_EXPIRING",
        payload: { contractId: c.id, contractNo: c.contractNo, endDate: c.endDate, daysLeft: days },
        // entityKey 含东八区日期：同日由 DB 唯一约束兜底防重，跨日可再次提醒
        entityKey: `CONTRACT_EXPIRING:${c.id}:${days}:${dayKey}`,
        receivers: Array.from(new Set([c.ownerUserId, ...adminIds]))
      });
      if (inserted > 0) created++;
    }
  }
  return { job: "contract-expiring", created, scanned, durationMs: Date.now() - t0 };
}

// INVOICE_OVERDUE_PAYMENT: 有 dueDate 按到期日逾期；无 dueDate 回退 actualIssueDate + 配置天数
// 去重按 (type + entityId + 今日),与 receiverUserId 无关 (一张发票可能同时通知 owner + 多 admin + 财务,
// 实体层面"今天已经发过"就跳过整次广播)
export async function invoiceOverdueJob(now: Date, admins?: { id: string }[]): Promise<JobResult> {
  await ensureConfigFresh();
  const t0 = Date.now();
  const remindDays = getConfig<number>("invoice.overdueRemindDays");
  const cutoff = new Date(startOfBusinessDay(now).getTime() - remindDays * 86_400_000);
  const today = todayStart(now);
  const dayKey = businessIsoDate(now).replace(/-/g, "");
  const adminList = admins ?? await prisma.user.findMany({ where: { role: { code: "ADMIN" }, deletedAt: null, status: "ACTIVE", isSystem: false }, select: { id: true } });
  const adminIds = adminList.map((a) => a.id);
  // finance 列表在循环外一次性拉,所有候选共享
  const finance = await prisma.user.findMany({ where: { role: { code: "FINANCE" }, deletedAt: null, status: "ACTIVE", isSystem: false }, select: { id: true } });
  const financeIds = finance.map((f) => f.id);

  const candidates = await prisma.invoice.findMany({
    where: {
      status: "ISSUED",
      deletedAt: null,
      OR: [
        { dueDate: { lt: startOfBusinessDay(now) } },
        { dueDate: null, actualIssueDate: { lte: cutoff } },
      ],
    },
    include: {
      contract: { select: { ownerUserId: true } }
    }
  });
  // JS 二次复核（防 mock/历史脏数据/时区边界漏判）
  const dueCandidates = candidates.filter((inv) => {
    if (inv.dueDate) return isContractPastEnd(inv.dueDate, now);
    return Boolean(inv.actualIssueDate && inv.actualIssueDate.getTime() <= cutoff.getTime());
  });
  const dqMap = await getOpenAgingExcludedIssues(dueCandidates.map((i) => i.id));
  const eligible = dueCandidates.filter((inv) => !(dqMap.get(inv.id) ?? []).includes("NO_INVOICE_REQUIRED"));
  const scanned = eligible.length;
  if (eligible.length === 0) {
    return { job: "invoice-overdue", created: 0, scanned, durationMs: Date.now() - t0 };
  }

  // 一次 groupBy 拿所有候选发票的"已确认回款"合计
  const invoiceIds = eligible.map((inv) => inv.id);
  const paidAgg = await prisma.payment.groupBy({
    by: ["invoiceId"],
    where: { invoiceId: { in: invoiceIds }, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
    _sum: { amount: true }
  });
  const paidByInvoice = new Map(
    paidAgg.map((p) => [p.invoiceId, new Prisma.Decimal(p._sum.amount ?? 0)])
  );

  // 一次 findMany 拿今天所有 INVOICE_OVERDUE_PAYMENT 消息,再 JS 里按 link.id 过滤
  // (Prisma JsonFilter 不支持路径 in,改用"拉全量 + JS 过滤")
  const candidateInvoiceIds = new Set(invoiceIds);
  const alreadySent = await prisma.message.findMany({
    where: { type: "INVOICE_OVERDUE_PAYMENT", createdAt: { gte: today } },
    select: { link: true }
  });
  const sentInvoiceIds = new Set(
    alreadySent
      .map((m) => (m.link as { id?: string } | null)?.id)
      .filter((id): id is string => !!id && candidateInvoiceIds.has(id))
  );

  let created = 0;
  for (const inv of eligible) {
    if (sentInvoiceIds.has(inv.id)) continue;
    const paid = paidByInvoice.get(inv.id) ?? new Prisma.Decimal(0);
    const remaining = new Prisma.Decimal(inv.amount).minus(paid);
    if (remaining.lte(MONEY_TOLERANCE)) continue;
    const issueDate = inv.actualIssueDate ?? inv.applyDate;
    const daysSinceIssue = businessDayDiff(now, issueDate);
    const daysOverdue = inv.dueDate ? businessDayDiff(now, inv.dueDate) : daysSinceIssue;
    const inserted = await emit(prisma, {
      type: "INVOICE_OVERDUE_PAYMENT",
      payload: {
        invoiceId: inv.id,
        invoiceNo: inv.invoiceNo || inv.applicationNo,
        customerName: inv.customerName,
        dueBased: Boolean(inv.dueDate),
        daysOverdue,
        daysSinceIssue,
        remaining: remaining.toFixed(2),
      },
      entityKey: `INVOICE_OVERDUE_PAYMENT:${inv.id}:${dayKey}`,
      receivers: Array.from(new Set([inv.contract.ownerUserId, ...adminIds, ...financeIds]))
    });
    if (inserted > 0) created++;
  }
  return { job: "invoice-overdue", created, scanned, durationMs: Date.now() - t0 };
}
