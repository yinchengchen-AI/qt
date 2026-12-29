// 合同到期未续签提醒: 仅发合同负责人, 按接收人可配置冷却(默认 14 天) + 止期变更触发。
// 不再向全部 ADMIN 逐合同广播; 不按 AI 条款判断自动抑制 (只能由人工修改止期/续签/完结触发停止)。
import { emit } from "@/server/events/bus";
import type { Prisma } from "@prisma/client";
import { flushPendingKicks } from "@/server/notifications/hub";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import type { JobResult } from "./runner";
import {
  REMINDER_LOOKBACK_MS,
  buildCooldownEntityKey,
  buildLastSentMap,
  shouldSendWithCooldown,
  withJobLock
} from "./notification-cooldown";

const DAY_MS = 86_400_000;
const RENEWAL_REMIND_AFTER_DAYS = 30;

/** 保留导出供既有调用/单测格式校验 (去重不再使用周键)。 */
export function isoWeekKey(d: Date): string {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export async function runContractRenewalRemind(now = new Date()): Promise<JobResult> {
  const t0 = Date.now();
  await ensureConfigFresh();
  const cooldownMs = getConfig<number>("reminder.cooldownDays") * DAY_MS;
  const cutoff = new Date(now.getTime() - RENEWAL_REMIND_AFTER_DAYS * DAY_MS);

  const outcome = await withJobLock("qt-job:contract-renewal-remind", async (tx: Prisma.TransactionClient) => {
    const candidates = await tx.contract.findMany({
      where: { status: "ACTIVE", endDate: { lt: cutoff }, deletedAt: null },
      select: { id: true, contractNo: true, customerName: true, endDate: true, ownerUserId: true }
    });
    if (candidates.length === 0) return { scanned: 0, created: 0 };

    const candidateIds = candidates.map((c) => c.id);
    const renewals = await tx.contract.findMany({
      where: { renewedFromId: { in: candidateIds }, deletedAt: null },
      select: { renewedFromId: true }
    });
    const renewedSourceIds = new Set(renewals.map((r) => r.renewedFromId));

    const recentMessages = await tx.message.findMany({
      where: {
        type: "CONTRACT_RENEWAL_REMIND",
        createdAt: { gte: new Date(now.getTime() - Math.max(REMINDER_LOOKBACK_MS, cooldownMs + DAY_MS)) }
      },
      select: { receiverUserId: true, link: true, entityKey: true, createdAt: true }
    });
    const lastSent = buildLastSentMap(recentMessages);
    let created = 0;

    for (const c of candidates) {
      if (renewedSourceIds.has(c.id)) continue;
      const fingerprint = `END_${c.endDate.toISOString().slice(0, 10)}`;
      const last = lastSent.get(`${c.id}|${c.ownerUserId}`);
      // 旧周键消息指纹 (yyyy-Www) 视为同条件最近发送, 上线切换不触发额外补发
      const effectiveLast = last && /^\d{4}-W\d{2}$/.test(last.fingerprint)
        ? { ...last, fingerprint }
        : last;
      if (!shouldSendWithCooldown(effectiveLast, fingerprint, now, cooldownMs)) continue;

      const daysExpired = Math.floor((now.getTime() - c.endDate.getTime()) / DAY_MS);
      try {
        const sent = await emit(tx, {
          type: "CONTRACT_RENEWAL_REMIND",
          payload: {
            contractId: c.id,
            contractNo: c.contractNo,
            customerName: c.customerName,
            endDate: c.endDate,
            daysExpired
          },
          entityKey: buildCooldownEntityKey("CONTRACT_RENEWAL_REMIND", c.id, now, fingerprint),
          receivers: [c.ownerUserId]
        });
        if (sent > 0) created++;
      } catch (e) {
        if ((e as { code?: string })?.code === "P2003") continue;
        throw e;
      }
    }
    return { scanned: candidates.length, created };
  });

  flushPendingKicks();
  return {
    job: "contract-renewal-remind",
    created: outcome?.created ?? 0,
    scanned: outcome?.scanned ?? 0,
    durationMs: Date.now() - t0
  };
}
