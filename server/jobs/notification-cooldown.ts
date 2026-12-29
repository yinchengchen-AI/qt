import { Prisma } from "@prisma/client";
import { businessIsoDate } from "@/lib/shared/business-date";
import { getConfig } from "@/server/services/system/config";

/** 默认 14 天冷却时长(保留导出兼容; shouldSendWithCooldown 未传 cooldownMs 时实时读 reminder.cooldownDays) */
export const REMINDER_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const REMINDER_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000; // 覆盖冷却窗口且小于 30 天回收站硬删周期

export type LastSentInfo = { sentAt: Date; fingerprint: string };

/** 解析消息中的合同 id（builder 统一写 link={kind:"contract", id}）。 */
export function linkContractId(link: unknown): string | null {
  if (!link || typeof link !== "object") return null;
  const id = (link as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export function fingerprintFromEntityKey(entityKey: string | null): string {
  if (!entityKey) return "";
  const idx = entityKey.lastIndexOf(":");
  return idx >= 0 ? entityKey.slice(idx + 1) : "";
}

export function buildCooldownEntityKey(type: string, contractId: string, now: Date, fingerprint: string): string {
  const day = businessIsoDate(now).replace(/-/g, "");
  return `${type}:${contractId}:${day}:${fingerprint}`;
}

export function shouldSendWithCooldown(
  last: LastSentInfo | undefined,
  fingerprint: string,
  now: Date,
  cooldownMs?: number
): boolean {
  if (!last) return true;
  const windowMs = cooldownMs ?? (getConfig<number>("reminder.cooldownDays") * 24 * 60 * 60 * 1000);
  if (now.getTime() - last.sentAt.getTime() >= windowMs) return true;
  return Boolean(fingerprint) && last.fingerprint !== fingerprint;
}

export function buildLastSentMap(
  rows: Array<{ receiverUserId: string; link: unknown; entityKey: string | null; createdAt: Date }>
): Map<string, LastSentInfo> {
  const sorted = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const map = new Map<string, LastSentInfo>();
  for (const row of sorted) {
    const cid = linkContractId(row.link);
    if (!cid) continue;
    map.set(`${cid}|${row.receiverUserId}`, {
      sentAt: row.createdAt,
      fingerprint: fingerprintFromEntityKey(row.entityKey)
    });
  }
  return map;
}

/**
 * 用事务级 advisory xact lock 包住整次 job 执行：锁随事务提交/回滚自动释放，
 * 不会出现连接池下 pg_advisory_unlock 落在不同连接上的泄漏。
 */
export async function withJobLock<T>(
  name: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T | null> {
  return (await import("@/server/db/prisma")).prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
      SELECT pg_try_advisory_xact_lock(hashtext(${name})) AS locked
    `;
    if (!rows[0]?.locked) return null;
    return fn(tx);
  }, { maxWait: 5_000, timeout: 30_000 });
}
