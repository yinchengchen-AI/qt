import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { parseBankTransactionRow } from "@/server/services/reconciliation";
const EXPECTED_HEADERS = ["交易日期", "流水号", "金额", "借贷方向", "币种", "对方户名", "对方账号", "对方开户行", "本方账号", "摘要", "用途"];
describe("银行流水导入模板", () => {
  it("主 sheet 仅表头不藏假数据行，示例 sheet 收支方向均可被正式解析器解析", async () => {
    const mod = await import("@/lib/reconciliation/template");
    const buf = await mod.buildBankImportTemplate();
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const main = wb.getWorksheet("银行流水");
    const sample = wb.getWorksheet("示例");
    expect(main).toBeDefined();
    expect(sample).toBeDefined();
    const headers = (main!.getRow(1).values as unknown[]).slice(1).map((v) => String(v ?? ""));
    expect(headers).toEqual(EXPECTED_HEADERS);
    expect(main!.rowCount).toBe(1);
    const sampleRows: Array<Record<string, unknown>> = [];
    sample!.eachRow((row, n) => {
      if (n === 1) return;
      const obj: Record<string, unknown> = {};
      headers.forEach((h, i) => { obj[h] = row.getCell(i + 1).value == null ? "" : String(row.getCell(i + 1).value); });
      sampleRows.push(obj);
    });
    expect(sampleRows.length).toBeGreaterThanOrEqual(2);
    const parsed = sampleRows.map((r, i) => parseBankTransactionRow(r, i + 2));
    expect(parsed.some((p) => p.direction === "IN")).toBe(true);
    expect(parsed.some((p) => p.direction === "OUT")).toBe(true);
    expect(parsed.every((p) => p.amount > 0)).toBe(true);
  });
});
