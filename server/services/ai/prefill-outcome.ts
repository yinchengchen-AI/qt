import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { businessIsoDate } from "@/lib/shared/business-date";
import { PREFILL_FIELD_NAMES, type PrefillFieldName } from "@/lib/validators/contract";

type ProposalFieldLite = { name: string; applicable: boolean; value: string | number | null };

function savedDateText(v: unknown): string {
  if (v instanceof Date) return businessIsoDate(v);
  const s = String(v ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : businessIsoDate(d);
}

function sameFieldValue(name: PrefillFieldName, proposalValue: string | number | null, savedValue: unknown): boolean {
  if (proposalValue === null || proposalValue === undefined) return savedValue === null || savedValue === undefined || savedValue === "";
  if (name === "signDate" || name === "startDate" || name === "endDate") return savedDateText(savedValue) === String(proposalValue);
  if (name === "totalAmount" || name === "taxRate") {
    try {
      return new Prisma.Decimal(String(savedValue)).equals(new Prisma.Decimal(String(proposalValue)));
    } catch {
      return false;
    }
  }
  return String(savedValue ?? "").trim() === String(proposalValue).trim();
}

/** best-effort 采纳统计; 失败只告警, 绝不阻断合同创建/更新。 */
export async function recordPrefillOutcome(opts: {
  userId: string;
  taskId?: string;
  appliedFields?: PrefillFieldName[];
  mode: "CREATE" | "EDIT";
  targetContractId: string;
  saved: Record<string, unknown>;
}): Promise<void> {
  try {
    if (!opts.taskId || !opts.appliedFields || opts.appliedFields.length === 0) return;
    const task = await prisma.aiTask.findFirst({
      where: {
        id: opts.taskId,
        requestedById: opts.userId,
        kind: "CONTRACT_PREFILL",
        status: "SUCCEEDED",
        mode: opts.mode
      },
      select: { id: true, entityId: true, result: true }
    });
    if (!task) return;
    if (opts.mode === "EDIT" && task.entityId !== opts.targetContractId) return;
    const result = task.result as { fields?: ProposalFieldLite[] } | null;
    const proposalFields = Array.isArray(result?.fields) ? result!.fields! : [];
    const byName = new Map(proposalFields.filter((f) => f && f.applicable).map((f) => [f.name, f]));
    const allowed = new Set<string>(PREFILL_FIELD_NAMES);
    const applied = Array.from(new Set(opts.appliedFields)).filter((name) => allowed.has(name) && byName.has(name));
    if (applied.length === 0) return;
    const fields: Record<string, "UNCHANGED" | "MODIFIED"> = {};
    let unchanged = 0;
    for (const name of applied) {
      const pf = byName.get(name)!;
      const ok = sameFieldValue(name, pf.value, opts.saved[name]);
      fields[name] = ok ? "UNCHANGED" : "MODIFIED";
      if (ok) unchanged++;
    }
    await prisma.aiTask.update({
      where: { id: task.id },
      data: {
        outcome: {
          submittedContractId: opts.targetContractId,
          mode: opts.mode,
          appliedCount: applied.length,
          unchangedCount: unchanged,
          modifiedCount: applied.length - unchanged,
          fields,
          recordedAt: new Date().toISOString()
        } as Prisma.InputJsonValue
      }
    });
  } catch (e) {
    console.warn("[ai-prefill] 采纳统计写入失败 (不影响合同保存):", e instanceof Error ? e.message : e);
  }
}
