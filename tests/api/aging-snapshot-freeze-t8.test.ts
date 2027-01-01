import { afterAll, describe, expect, it } from "vitest";
import type { AgingSnapshot } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { businessDayEnd, businessIsoDate, parseIsoDateOnly } from "@/lib/shared/business-date";
import { runAgingSnapshot } from "@/server/jobs/aging-snapshot";
import { getInvoiceAging } from "@/server/services/statistics";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

function shiftIso(iso: string, days: number): string {
  const parts = parseIsoDateOnly(iso);
  if (!parts) throw new Error("invalid date");
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return shifted.toISOString().slice(0, 10);
}

function snapshotComparable(row: AgingSnapshot) {
  return {
    ...row,
    asOfDate: row.asOfDate.toISOString(),
    bucket0_30: row.bucket0_30.toFixed(2),
    bucket31_60: row.bucket31_60.toFixed(2),
    bucket61_90: row.bucket61_90.toFixed(2),
    bucket90: row.bucket90.toFixed(2),
    totalReceivable: row.totalReceivable.toFixed(2),
    dataQualityExcluded: row.dataQualityExcluded.toFixed(2),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

afterAll(async () => {
  await runCleanupSteps([], () => prisma.$disconnect());
});

describe("runAgingSnapshot 冻结历史并批量补缺", () => {
  it("昨日 sentinel 不改写、前日缺失补齐、今日刷新，第二次只写今日且恢复原快照逐字段一致", async () => {
    const now = new Date();
    const today = businessIsoDate(now);
    const yesterday = shiftIso(today, -1);
    const dayBefore = shiftIso(today, -2);
    const dates = [dayBefore, yesterday, today];
    const asOfDates = dates.map((date) => new Date(`${date}T00:00:00.000Z`));
    const keyWhere = { asOfDate: { in: asOfDates }, basis: { in: ["issue", "due"] } };
    const backup = await prisma.agingSnapshot.findMany({ where: keyWhere, orderBy: [{ asOfDate: "asc" }, { basis: "asc" }] });
    const adminRow = await prisma.user.findFirstOrThrow({
      where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null },
      select: { id: true, employeeNo: true, name: true, email: true },
    });
    const admin: SessionUser = { ...adminRow, email: adminRow.email ?? "admin@example.test", roleCode: "ADMIN", permissions: [] };

    try {
      for (const [date, values] of [[yesterday, "888888"], [today, "999999"]] as const) {
        for (const basis of ["issue", "due"] as const) {
          await prisma.agingSnapshot.upsert({
            where: { asOfDate_basis: { asOfDate: new Date(`${date}T00:00:00.000Z`), basis } },
            update: {
              bucket0_30: values,
              bucket31_60: values,
              bucket61_90: values,
              bucket90: values,
              totalReceivable: values,
              invoiceCount: 777,
              dataQualityExcluded: values,
              dataQualityInvoiceCount: 777,
            },
            create: {
              asOfDate: new Date(`${date}T00:00:00.000Z`),
              basis,
              bucket0_30: values,
              bucket31_60: values,
              bucket61_90: values,
              bucket90: values,
              totalReceivable: values,
              invoiceCount: 777,
              dataQualityExcluded: values,
              dataQualityInvoiceCount: 777,
            },
          });
        }
      }
      await prisma.agingSnapshot.deleteMany({ where: { asOfDate: new Date(`${dayBefore}T00:00:00.000Z`) } });

      const first = await runAgingSnapshot(now, 3);
      expect(first).toEqual({ upserted: 4, days: 3 });
      const yesterdayRows = await prisma.agingSnapshot.findMany({ where: { asOfDate: new Date(`${yesterday}T00:00:00.000Z`) } });
      expect(yesterdayRows).toHaveLength(2);
      expect(yesterdayRows.every((row) => row.totalReceivable.toFixed(2) === "888888.00" && row.invoiceCount === 777)).toBe(true);
      const createdPast = await prisma.agingSnapshot.findMany({ where: { asOfDate: new Date(`${dayBefore}T00:00:00.000Z`) } });
      expect(createdPast).toHaveLength(2);
      expect(createdPast.every((row) => row.totalReceivable.toFixed(2) !== "888888.00")).toBe(true);

      for (const basis of ["issue", "due"] as const) {
        const parts = parseIsoDateOnly(dayBefore)!;
        const expected = await getInvoiceAging(admin, { basis, asOf: businessDayEnd(parts.year, parts.month, parts.day), pageSize: 200 });
        const actual = createdPast.find((row) => row.basis === basis)!;
        expect(actual.totalReceivable.toNumber()).toBe(expected.summary.totalReceivable);
        expect(actual.invoiceCount).toBe(expected.total);
        expect(actual.dataQualityExcluded.toNumber()).toBe(expected.dataQualityExcluded.amount);
        expect(actual.dataQualityInvoiceCount).toBe(expected.dataQualityExcluded.invoiceCount);
        expect({
          "0-30": actual.bucket0_30.toNumber(),
          "31-60": actual.bucket31_60.toNumber(),
          "61-90": actual.bucket61_90.toNumber(),
          "90+": actual.bucket90.toNumber(),
        }).toEqual(expected.buckets);
      }
      const todayRows = await prisma.agingSnapshot.findMany({ where: { asOfDate: new Date(`${today}T00:00:00.000Z`) } });
      expect(todayRows).toHaveLength(2);
      for (const basis of ["issue", "due"] as const) {
        const parts = parseIsoDateOnly(today)!;
        const expected = await getInvoiceAging(admin, { basis, asOf: businessDayEnd(parts.year, parts.month, parts.day), pageSize: 200 });
        const actual = todayRows.find((row) => row.basis === basis)!;
        expect(actual.totalReceivable.toNumber()).toBe(expected.summary.totalReceivable);
        expect(actual.invoiceCount).toBe(expected.total);
        expect(actual.dataQualityExcluded.toNumber()).toBe(expected.dataQualityExcluded.amount);
        expect(actual.dataQualityInvoiceCount).toBe(expected.dataQualityExcluded.invoiceCount);
        expect({
          "0-30": actual.bucket0_30.toNumber(),
          "31-60": actual.bucket31_60.toNumber(),
          "61-90": actual.bucket61_90.toNumber(),
          "90+": actual.bucket90.toNumber(),
        }).toEqual(expected.buckets);
      }

      const second = await runAgingSnapshot(now, 3);
      expect(second).toEqual({ upserted: 2, days: 3 });
      const yesterdayAfterSecond = await prisma.agingSnapshot.findMany({ where: { asOfDate: new Date(`${yesterday}T00:00:00.000Z`) } });
      expect(yesterdayAfterSecond.every((row) => row.totalReceivable.toFixed(2) === "888888.00")).toBe(true);
    } finally {
      await runCleanupSteps([
        { name: "delete touched snapshot keys", run: () => prisma.agingSnapshot.deleteMany({ where: keyWhere }) },
        ...backup.map((row, index) => ({
          name: `restore snapshot ${index}`,
          run: () => prisma.agingSnapshot.create({ data: row }),
        })),
        { name: "verify exact snapshot restoration", run: async () => {
          const restored = await prisma.agingSnapshot.findMany({ where: keyWhere, orderBy: [{ asOfDate: "asc" }, { basis: "asc" }] });
          expect(restored.map(snapshotComparable)).toEqual(backup.map(snapshotComparable));
        } },
      ]);
    }
  });

  it("NaN days 直接返回零写入结果，不抛错也不改快照", async () => {
    const before = await prisma.agingSnapshot.count();
    await expect(runAgingSnapshot(new Date(), Number.NaN)).resolves.toEqual({ upserted: 0, days: 0 });
    expect(await prisma.agingSnapshot.count()).toBe(before);
  });
});
