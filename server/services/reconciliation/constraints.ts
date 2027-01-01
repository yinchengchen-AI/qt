// 对账服务内 Prisma 唯一约束错误精确判别（兼容 Prisma 7 driver adapter 的 meta 形态）

function collectStrings(v: unknown, depth = 0): string[] {
  if (v == null || depth > 6) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap((item) => collectStrings(item, depth + 1));
  if (typeof v === "object") {
    return Object.values(v as Record<string, unknown>).flatMap((item) => collectStrings(item, depth + 1));
  }
  return [];
}

export function isPrismaP2002(e: unknown): boolean {
  return !!e && typeof e === "object" && (e as { code?: unknown }).code === "P2002";
}

/** 仅识别 BankTransaction 活跃匹配对 paymentId 的部分唯一索引冲突（不误判 BankTx_Dedupe_Key 等导入去重冲突）。 */
export function isActivePaymentOccupancyConflict(e: unknown): boolean {
  if (!isPrismaP2002(e)) return false;
  const meta = (e as { meta?: unknown }).meta;
  const msg = typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message : "";
  if (msg.includes("BankTransaction_active_payment_uidx")) return true;
  const strings = collectStrings(meta);
  for (const s of strings) {
    if (s.includes("BankTransaction_active_payment_uidx")) return true;
    const normalized = s.replace(/["'`\s]/g, "").toLowerCase();
    // 单列 paymentId 目标（约束字段数组或索引字段）；整串组合约束逗号分隔不会等于单字段 paymentId
    if (normalized === "paymentid") return true;
  }
  return false;
}

/** 跨模块/驱动适配器识别可重试的序列化冲突与死锁（PG 40001 / 40P01 / Prisma P2034）。 */
export function isRetryableSerializationError(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const code = (e as { code?: unknown }).code;
  if (code === "P2034" || code === "40001" || code === "40P01") return true;
  const msg = (e as { message?: unknown }).message;
  if (typeof msg === "string" && (msg.includes("could not serialize access") || msg.includes("deadlock detected") || msg.includes("40P01"))) {
    return true;
  }
  const meta = (e as { meta?: unknown }).meta;
  const strings = collectStrings(meta);
  return strings.some((s) => s === "40001" || s === "40P01");
}
