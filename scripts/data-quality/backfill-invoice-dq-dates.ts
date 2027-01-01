#!/usr/bin/env tsx
/**
 * 应收账龄异常日期回填（只修真正异常的字段，默认 dry-run）。
 * 仅处理有 OPEN INVALID_AGING_DATE 的 ISSUED 未删发票，且 invoiceNo 可空安全跳过匹配。
 *
 * 用法:
 *   npx tsx scripts/data-quality/backfill-invoice-dq-dates.ts --dry-run
 *   npx tsx scripts/data-quality/backfill-invoice-dq-dates.ts --apply
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { audit } from "@/server/audit";
import { parseIsoDateOnly } from "@/lib/shared/business-date";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";

const CUTOFF = new Date("2000-01-01T00:00:00.000Z");
const DEFAULT_CSV_PATH = path.resolve("ops/legacy/csv/invoices.csv");

export type LegacyInvoice = {
  id: string;
  invoiceNo: string;
  amount: Prisma.Decimal.Value;
  invoiceDate: string;
};

function parseDateToShanghai(value: string): Date | null {
  const text = value.trim();
  if (!text) return null;
  const datePart = /^(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
  if (datePart && !parseIsoDateOnly(datePart)) return null;
  const normalized = (text.includes("T") ? text : text.replace(/\s+/, "T")).replace(/\.(\d{3})\d*/, ".$1");
  const withTime = /^\d{4}-\d{2}-\d{2}$/.test(normalized) ? `${normalized}T00:00:00` : normalized;
  const timeMatch = /T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(withTime);
  if (timeMatch && (Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59 || Number(timeMatch[3] ?? 0) > 59)) {
    return null;
  }
  const full = /([zZ]|[+-]\d{2}:?\d{2})$/.test(withTime) ? withTime : `${withTime}+08:00`;
  const date = new Date(full);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseLegacyCsv(content: string): LegacyInvoice[] {
  const raw = content.replace(/^\uFEFF/, "");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const header = lines[0]!.split("\t").map((s) => s.trim());
  const idIdx = header.indexOf("ID");
  const noIdx = header.indexOf("InvoiceNo");
  const amountIdx = header.indexOf("InvoiceAmount");
  const dateIdx = header.indexOf("InvoiceDate");
  if ([idIdx, noIdx, amountIdx, dateIdx].some((i) => i < 0)) {
    throw new Error("legacy invoices.csv 缺少预期列");
  }
  return lines.slice(1).map((line) => {
    const cols = line.split("\t");
    const amountText = (cols[amountIdx] ?? "").trim();
    return {
      id: (cols[idIdx] ?? "").trim(),
      invoiceNo: (cols[noIdx] ?? "").trim(),
      amount: amountText,
      invoiceDate: (cols[dateIdx] ?? "").trim(),
    };
  });
}

function stripDupSuffix(invoiceNo: string): { base: string; index: number } {
  const m = invoiceNo.match(/^(.*)-DUP(\d+)$/);
  if (!m) return { base: invoiceNo, index: 0 };
  return { base: m[1]!, index: Number(m[2]!) };
}

function resolveSource(
  current: { invoiceNo: string | null; amount: Prisma.Decimal.Value },
  byBase: Map<string, LegacyInvoice[]>,
): LegacyInvoice | null {
  const no = current.invoiceNo?.trim();
  if (!no) return null;
  const { base, index } = stripDupSuffix(no);
  const rows = (byBase.get(base) ?? []).slice().sort((a, b) => Number(a.id) - Number(b.id));
  const candidate = rows[index];
  if (!candidate) return null;
  try {
    const candAmt = new Prisma.Decimal(candidate.amount);
    const curAmt = new Prisma.Decimal(current.amount);
    if (!candAmt.isFinite() || !curAmt.isFinite()) return null;
    if (candAmt.minus(curAmt).abs().greaterThan(MONEY_TOLERANCE)) return null;
  } catch {
    return null;
  }
  return candidate;
}

/**
 * 纯规划：只覆盖真正早于 2000-01-01 的异常日期字段；原本正常的 actualIssueDate / dueDate 绝不连累覆盖。
 * 当所有日期均不再异常时返回 resolveIssue=true（可关闭对应 OPEN 问题）。
 */
export function planInvoiceDqDateFix(
  inv: { actualIssueDate: Date | null; dueDate: Date | null },
  legacyDate: Date,
): { data: { actualIssueDate?: Date; dueDate?: Date }; resolveIssue: boolean } {
  if (Number.isNaN(legacyDate.getTime()) || legacyDate < CUTOFF) {
    return { data: {}, resolveIssue: false };
  }
  const data: { actualIssueDate?: Date; dueDate?: Date } = {};
  if (inv.actualIssueDate && inv.actualIssueDate < CUTOFF) data.actualIssueDate = legacyDate;
  if (inv.dueDate && inv.dueDate < CUTOFF) data.dueDate = new Date(legacyDate.getTime() + 30 * 86_400_000);
  const nextA = data.actualIssueDate ?? inv.actualIssueDate;
  const nextD = data.dueDate ?? inv.dueDate;
  const stillBad = Boolean((nextA && nextA < CUTOFF) || (nextD && nextD < CUTOFF));
  return { data, resolveIssue: !stillBad };
}

export type BackfillResult = {
  mode: "apply" | "dry-run";
  candidates: number;
  matched: number;
  skipped: number;
  concurrentSkipped: number;
  updated: number;
  samples: string[];
};

export type BackfillOptions = {
  apply: boolean;
  csvPath?: string;
  legacyRows?: LegacyInvoice[];
  /** 可选显式发票范围（测试或小批量定向核对使用）；CLI 不传即处理全部符合条件记录。 */
  invoiceIds?: string[];
};

export async function runBackfillInvoiceDqDates(options: BackfillOptions): Promise<BackfillResult> {
  if (options.invoiceIds && options.invoiceIds.length === 0) {
    return {
      mode: options.apply ? "apply" : "dry-run",
      candidates: 0,
      matched: 0,
      skipped: 0,
      concurrentSkipped: 0,
      updated: 0,
      samples: [],
    };
  }
  const legacyRows = options.legacyRows ?? parseLegacyCsv(readFileSync(options.csvPath ?? DEFAULT_CSV_PATH, "utf8"));
  const byBase = new Map<string, LegacyInvoice[]>();
  for (const row of legacyRows) {
    const list = byBase.get(row.invoiceNo) ?? [];
    list.push(row);
    byBase.set(row.invoiceNo, list);
  }

  const invoices = await prisma.invoice.findMany({
    where: {
      deletedAt: null,
      status: "ISSUED",
      ...(options.invoiceIds ? { id: { in: options.invoiceIds } } : {}),
      OR: [{ actualIssueDate: { lt: CUTOFF } }, { dueDate: { lt: CUTOFF } }],
    },
    select: { id: true, invoiceNo: true, amount: true, actualIssueDate: true, dueDate: true },
  });

  const issues = invoices.length
    ? await prisma.invoiceDataQualityIssue.findMany({
        where: { invoiceId: { in: invoices.map((i) => i.id) }, issueCode: "INVALID_AGING_DATE", status: "OPEN" },
        select: { invoiceId: true, id: true },
      })
    : [];
  const issueIdByInvoice = new Map(issues.map((i) => [i.invoiceId, i.id]));

  const work: Array<{
    invoiceId: string;
  }> = [];
  let skipped = 0;
  const samples: string[] = [];

  for (const inv of invoices) {
    // 只处理 OPEN INVALID_AGING_DATE 记录对应的发票
    const issueId = issueIdByInvoice.get(inv.id);
    if (!issueId) {
      skipped += 1;
      continue;
    }
    const source = resolveSource({ invoiceNo: inv.invoiceNo, amount: inv.amount }, byBase);
    if (!source) {
      skipped += 1;
      continue;
    }
    const sourceDate = parseDateToShanghai(source.invoiceDate);
    if (!sourceDate) {
      skipped += 1;
      continue;
    }
    const plan = planInvoiceDqDateFix(inv, sourceDate);
    if (Object.keys(plan.data).length === 0) {
      skipped += 1;
      continue;
    }
    if (samples.length < 12) {
      samples.push(`${inv.invoiceNo ?? "-"}:${source.invoiceDate}:${Object.keys(plan.data).join("+")}`);
    }
    work.push({ invoiceId: inv.id });
  }

  let updated = 0;
  let concurrentSkipped = 0;
  if (options.apply && work.length > 0) {
    // 分块事务：每块发票更新、OPEN 问题关闭与逐笔审计同块原子提交
    for (let start = 0; start < work.length; start += 50) {
      const chunk = work.slice(start, start + 50);
      await prisma.$transaction(async (tx) => {
        const now = new Date();
        for (const item of chunk) {
          await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "Invoice" WHERE "id" = ${item.invoiceId} FOR UPDATE
          `;
          const fresh = await tx.invoice.findFirst({
            where: { id: item.invoiceId, deletedAt: null, status: "ISSUED" },
            select: { id: true, invoiceNo: true, amount: true, actualIssueDate: true, dueDate: true },
          });
          const freshIssue = fresh
            ? await tx.invoiceDataQualityIssue.findFirst({
                where: { invoiceId: fresh.id, issueCode: "INVALID_AGING_DATE", status: "OPEN" },
                select: { id: true },
              })
            : null;
          const source = fresh ? resolveSource(fresh, byBase) : null;
          const sourceDate = source ? parseDateToShanghai(source.invoiceDate) : null;
          const freshPlan = fresh && sourceDate ? planInvoiceDqDateFix(fresh, sourceDate) : null;
          if (!fresh || !freshIssue || !freshPlan || Object.keys(freshPlan.data).length === 0) {
            concurrentSkipped += 1;
            continue;
          }

          await tx.invoice.update({
            where: { id: fresh.id },
            data: { ...freshPlan.data, updatedAt: now },
          });
          if (freshPlan.resolveIssue) {
            await tx.invoiceDataQualityIssue.updateMany({
              where: { id: freshIssue.id, status: "OPEN" },
              data: { status: "RESOLVED", resolvedAt: now, updatedAt: now },
            });
          }
          const before: Record<string, string | null> = {};
          const after: Record<string, string | null> = {};
          if (freshPlan.data.actualIssueDate) {
            before.actualIssueDate = fresh.actualIssueDate?.toISOString() ?? null;
            after.actualIssueDate = freshPlan.data.actualIssueDate.toISOString();
          }
          if (freshPlan.data.dueDate) {
            before.dueDate = fresh.dueDate?.toISOString() ?? null;
            after.dueDate = freshPlan.data.dueDate.toISOString();
          }
          await audit(tx, {
            actorId: "system",
            action: "INVOICE_DQ_DATE_BACKFILL",
            entity: "Invoice",
            entityId: fresh.id,
            before,
            after,
          });
          updated += 1;
        }
      }, { timeout: 60000 });
    }
  }

  return {
    mode: options.apply ? "apply" : "dry-run",
    candidates: invoices.length,
    matched: work.length,
    skipped,
    concurrentSkipped,
    updated,
    samples,
  };
}

export async function main(argv: string[] = process.argv): Promise<BackfillResult> {
  const apply = argv.includes("--apply");
  const result = await runBackfillInvoiceDqDates({ apply });
  console.log(
    `[backfill-invoice-dq-dates] mode=${result.mode} candidates=${result.candidates} matched=${result.matched} skipped=${result.skipped} updated=${result.updated}`,
  );
  for (const sample of result.samples) {
    console.log(`[SAMPLE]\t${sample}`);
  }
  if (!apply) {
    console.log("\n确认无误后运行: npx tsx scripts/data-quality/backfill-invoice-dq-dates.ts --apply");
  }
  return result;
}

const isDirectRun = process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
