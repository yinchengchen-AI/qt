#!/usr/bin/env tsx
/**
 * 应收账龄发票数据质量分类/打标 CLI（与在线“重新检测数据质量”共用同一分类与规划规则）。
 * 规则见 lib/invoice/data-quality.ts（四类 issueCode）。默认 dry-run 只预览不写库。
 *
 * 用法:
 *   npx tsx scripts/data-quality/classify-invoice-dq.ts --dry-run
 *   npx tsx scripts/data-quality/classify-invoice-dq.ts --apply
 */
import { pathToFileURL } from "node:url";
import { prisma } from "@/server/db/prisma";
import { executeInvoiceDqReclassify, type DqReclassifySummary } from "@/server/services/invoice/data-quality";

export async function main(argv: string[] = process.argv): Promise<DqReclassifySummary> {
  const apply = argv.includes("--apply");
  const result = await executeInvoiceDqReclassify({ apply, actorId: "system" });
  // issueRows 统一表示命中的 (发票, 问题码) 问题行数（而非不同 code 种类数），dry-run 与 apply 口径一致
  console.log(
    `[classify-invoice-dq] mode=${result.apply ? "apply" : "dry-run"} issueRows=${result.issueRows} affectedInvoices=${result.affectedInvoices} create=${result.createCount} reopen=${result.reopenCount} autoResolve=${result.autoResolveCount} update=${result.updateCount}`,
  );
  const entries = Object.entries(result.byCode).sort((a, b) => b[1].amount - a[1].amount || a[0].localeCompare(b[0]));
  for (const [code, stat] of entries) {
    console.log(`[${code}] count=${stat.count} amount=${stat.amount.toFixed(2)}`);
  }
  if (!result.apply) {
    console.log("\n确认无误后运行: npx tsx scripts/data-quality/classify-invoice-dq.ts --apply");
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
