// 账龄日快照：历史日期只补缺且冻结，今日两种基准按当前运行刷新。
// 所有缺失日期共用一次基础数据批量抓取；物理回款截止使用 COALESCE(confirmedAt, receivedAt)。
import { prisma } from "@/server/db/prisma";
import { businessDayEnd, businessIsoDate, parseIsoDateOnly } from "@/lib/shared/business-date";
import { calculateAgingBatch } from "@/server/services/statistics/aging-batch";

export type AgingSnapshotResult = {
  upserted: number;
  days: number;
};

type Basis = "issue" | "due";
const BASES: readonly Basis[] = ["issue", "due"];

function shiftBusinessIso(iso: string, days: number): string {
  const parts = parseIsoDateOnly(iso);
  if (!parts) throw new Error(`无效业务日期: ${iso}`);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days)).toISOString().slice(0, 10);
}

export async function runAgingSnapshot(now: Date = new Date(), days = 30): Promise<AgingSnapshotResult> {
  if (!Number.isFinite(days) || !Number.isInteger(days) || days <= 0) return { upserted: 0, days: 0 };
  const today = businessIsoDate(now);
  const dates = Array.from({ length: days }, (_, index) => shiftBusinessIso(today, index - days + 1));
  const dbDate = (date: string) => new Date(`${date}T00:00:00.000Z`);
  const existing = await prisma.agingSnapshot.findMany({
    where: { asOfDate: { in: dates.map(dbDate) }, basis: { in: [...BASES] } },
    select: { asOfDate: true, basis: true },
  });
  const existingKeys = new Set(existing.map((row) => `${row.asOfDate.toISOString().slice(0, 10)}|${row.basis}`));
  const neededDates = dates.filter((date) => date === today || BASES.some((basis) => !existingKeys.has(`${date}|${basis}`)));
  const calculated = await calculateAgingBatch({
    bases: BASES,
    dates: neededDates.map((date) => {
      const parts = parseIsoDateOnly(date)!;
      const asOfEnd = businessDayEnd(parts.year, parts.month, parts.day);
      return { key: date, asOf: asOfEnd, asOfEnd };
    }),
  });
  const resultByKey = new Map(calculated.map((row) => [`${row.key}|${row.basis}`, row]));
  const writeData = (date: string, basis: Basis) => {
    const result = resultByKey.get(`${date}|${basis}`);
    if (!result) throw new Error(`账龄批量结果缺失: ${date}|${basis}`);
    return {
      asOfDate: dbDate(date),
      basis,
      bucket0_30: result.buckets["0-30"],
      bucket31_60: result.buckets["31-60"],
      bucket61_90: result.buckets["61-90"],
      bucket90: result.buckets["90+"],
      totalReceivable: result.totalReceivable,
      invoiceCount: result.invoiceCount,
      dataQualityExcluded: result.dataQualityExcludedAmount,
      dataQualityInvoiceCount: result.dataQualityExcludedInvoiceCount,
    };
  };

  const missingPast = dates.flatMap((date) => date === today
    ? []
    : BASES.filter((basis) => !existingKeys.has(`${date}|${basis}`)).map((basis) => writeData(date, basis)));
  const pastCreated = missingPast.length > 0
    ? await prisma.agingSnapshot.createMany({ data: missingPast, skipDuplicates: true })
    : { count: 0 };

  for (const basis of BASES) {
    const data = writeData(today, basis);
    await prisma.agingSnapshot.upsert({
      where: { asOfDate_basis: { asOfDate: dbDate(today), basis } },
      update: {
        bucket0_30: data.bucket0_30,
        bucket31_60: data.bucket31_60,
        bucket61_90: data.bucket61_90,
        bucket90: data.bucket90,
        totalReceivable: data.totalReceivable,
        invoiceCount: data.invoiceCount,
        dataQualityExcluded: data.dataQualityExcluded,
        dataQualityInvoiceCount: data.dataQualityInvoiceCount,
      },
      create: data,
    });
  }
  // upserted 保留旧字段名：实际表示“历史补缺成功行数 + 今日 upsert 的 2 行”。
  return { upserted: pastCreated.count + BASES.length, days };
}
