import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseDelimitedText, decodeStatementBuffer, getSourceRow } from "@/lib/reconciliation/statement-text";
import { parseStatementFile, parseBankTransactionRow } from "@/server/services/reconciliation";
import { businessDateParts } from "@/lib/shared/business-date";
function gbkHeaderBytes(): Buffer {
  return Buffer.concat([
    Buffer.from([0xc1, 0xf7, 0xcb, 0xae, 0xba, 0xc5]),
    Buffer.from(","),
    Buffer.from([0xbd, 0xbb, 0xd2, 0xd7, 0xc8, 0xd5, 0xc6, 0xda]),
    Buffer.from(","),
    Buffer.from([0xbd, 0xf0, 0xb6, 0xee]),
    Buffer.from("\r\n"),
  ]);
}
describe("银行流水编码与物理行号", () => {
  it("GBK CSV 字节用 GB18030 兜底解码且不乱码", async () => {
    const buf = Buffer.concat([gbkHeaderBytes(), Buffer.from("GB001,2026-08-20,1234.50\r\n", "ascii")]);
    const text = decodeStatementBuffer(buf);
    expect(text).toContain("流水号,交易日期,金额");
    const rows = parseDelimitedText(text);
    expect(rows).toEqual([{ 流水号: "GB001", 交易日期: "2026-08-20", 金额: "1234.50" }]);
    const fileRows = await parseStatementFile(buf, "gbk-statement.csv");
    expect(fileRows).toHaveLength(1);
    expect(parseBankTransactionRow(fileRows[0]!, 2).amount).toBe(1234.5);
  });
  it("UTF-8 BOM 正常解码且不残留 BOM", () => {
    const text = decodeStatementBuffer(Buffer.from("\uFEFF流水号,交易日期,金额\nA1,2026-08-20,10", "utf8"));
    expect(text.startsWith("\uFEFF")).toBe(false);
    expect(parseDelimitedText(text)[0]).toEqual({ 流水号: "A1", 交易日期: "2026-08-20", 金额: "10" });
  });
  it("跳过空行但保留原始物理行号且 __sourceRow 不可枚举", () => {
    const rows = parseDelimitedText("\n流水号,交易日期,金额\nR1,2026-08-20,100\n\nR2,2026-08-21,200\n   \nR3,bad-date,xx\n");
    expect(rows).toHaveLength(3);
    expect(getSourceRow(rows[0]!, 99)).toBe(3);
    expect(getSourceRow(rows[1]!, 99)).toBe(5);
    expect(getSourceRow(rows[2]!, 99)).toBe(7);
    expect(Object.keys(rows[0]!)).not.toContain("__sourceRow");
    expect(rows[0]).toEqual({ 流水号: "R1", 交易日期: "2026-08-20", 金额: "100" });
  });
  it(".xlsx 解析行也携带非枚举源行号", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("S");
    ws.addRow(["流水号", "交易日期", "金额"]);
    ws.addRow(["X1", "2026-08-20", 100]);
    ws.addRow([]);
    ws.addRow(["X2", "2026-08-21", 200]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const rows = await parseStatementFile(buf, "s.xlsx");
    expect(rows).toHaveLength(2);
    expect(getSourceRow(rows[0]!, 0)).toBe(2);
    expect(getSourceRow(rows[1]!, 0)).toBe(4);
  });
});
describe("东八区交易日期解析", () => {
  async function loadParser(): Promise<(raw: unknown) => Date> {
    const mod = await import("@/lib/reconciliation/parse-date");
    return mod.parseBankTransactionDate;
  }
  it("纯日期按东八区当日零点解析，带时间按东八区墙钟解析", async () => {
    const parse = await loadParser();
    expect(parse("2026-08-20").toISOString()).toBe("2026-08-19T16:00:00.000Z");
    expect(parse("2026/8/5").toISOString()).toBe("2026-08-04T16:00:00.000Z");
    expect(parse("20260820").toISOString()).toBe("2026-08-19T16:00:00.000Z");
    expect(parse("2026/08/20 10:30").toISOString()).toBe("2026-08-20T02:30:00.000Z");
    expect(parse("2026-08-20 23:59:59").toISOString()).toBe("2026-08-20T15:59:59.000Z");
  });
  it("显式时区 ISO 保持原时刻，Excel 序列号转对应东八区日期", async () => {
    const parse = await loadParser();
    expect(parse("2026-08-20T10:30:00+08:00").toISOString()).toBe("2026-08-20T02:30:00.000Z");
    expect(parse("2026-08-20T10:30:00Z").toISOString()).toBe("2026-08-20T10:30:00.000Z");
    const d = parse("46254");
    expect(businessDateParts(d)).toEqual({ year: 2026, month: 8, day: 20 });
  });
  it("非法日历日进位拒绝、乱码格式拒绝", async () => {
    const parse = await loadParser();
    expect(() => parse("2026-02-30")).toThrow("交易日期无效");
    expect(() => parse("2026-13-01")).toThrow("交易日期无效");
    expect(() => parse("2026-02-30T10:00:00Z")).toThrow("交易日期无效");
    expect(() => parse("abc")).toThrow("交易日期格式无效");
  });
  it("跨服务器时区 (UTC / Asia/Shanghai / America/New_York) 解析结果完全一致", () => {
    const tsxBin = path.resolve("node_modules/.bin/tsx");
    const script = [
      'import { parseBankTransactionDate } from "./lib/reconciliation/parse-date";',
      'const vals = ["2026-08-20", "2026/08/20 10:30", "2026-12-31T16:00:00Z"];',
      'process.stdout.write(JSON.stringify(vals.map((v) => parseBankTransactionDate(v).toISOString())));',
    ].join("\n");
    const outputs = ["UTC", "Asia/Shanghai", "America/New_York"].map((tz) =>
      execFileSync(tsxBin, ["-e", script], {
        cwd: process.cwd(),
        env: { ...process.env, TZ: tz, DATABASE_URL: process.env.DATABASE_URL },
        encoding: "utf8",
        timeout: 25000,
      }).trim(),
    );
    const expected = JSON.stringify(["2026-08-19T16:00:00.000Z", "2026-08-20T02:30:00.000Z", "2026-12-31T16:00:00.000Z"]);
    expect(outputs).toEqual([expected, expected, expected]);
  }, 90000);
  it("带时区 ISO 的毫秒小数秒精确保留不截断", async () => {
    const parse = await loadParser();
    expect(parse("2026-08-20T10:30:00.123Z").toISOString()).toBe("2026-08-20T10:30:00.123Z");
    expect(parse("2026-08-20T10:30:00.456+08:00").toISOString()).toBe("2026-08-20T02:30:00.456Z");
  });
});
describe("金额方向、借贷分列、币种与本方账号解析", () => {
  it("负数与括号负数解析为 OUT 且金额为正绝对值，不再冒充收入也不拒绝", () => {
    const r1 = parseBankTransactionRow({ 流水号: "N1", 交易日期: "2026-08-20", 金额: "-5000" }, 2);
    expect(r1).toMatchObject({ amount: 5000, direction: "OUT", currency: "CNY", accountNo: "" });
    const r2 = parseBankTransactionRow({ 流水号: "N2", 交易日期: "2026-08-20", 金额: "(1,234.50)" }, 2);
    expect(r2).toMatchObject({ amount: 1234.5, direction: "OUT" });
    const r3 = parseBankTransactionRow({ 流水号: "N3", 交易日期: "2026-08-20", 金额: "（200）" }, 2);
    expect(r3).toMatchObject({ amount: 200, direction: "OUT" });
  });
  it("借贷分列金额映射方向且借贷同时非零拒绝", () => {
    const credit = parseBankTransactionRow({ 流水号: "CR1", 交易日期: "2026-08-20", 借方发生额: "", 贷方发生额: "800" }, 2);
    expect(credit).toMatchObject({ amount: 800, direction: "IN" });
    const debit = parseBankTransactionRow({ 流水号: "DB1", 交易日期: "2026-08-20", 借方发生额: "300", 贷方发生额: "" }, 2);
    expect(debit).toMatchObject({ amount: 300, direction: "OUT" });
    expect(() => parseBankTransactionRow({ 流水号: "B1", 交易日期: "2026-08-20", 借方发生额: "300", 贷方发生额: "800" }, 2)).toThrow(/借贷|方向/);
  });
  it("方向列覆盖单笔金额默认方向，非法方向列拒绝", () => {
    expect(parseBankTransactionRow({ 流水号: "D1", 交易日期: "2026-08-20", 金额: "100", 借贷方向: "借" }, 2)).toMatchObject({ amount: 100, direction: "OUT" });
    expect(parseBankTransactionRow({ 流水号: "D2", 交易日期: "2026-08-20", 金额: "-100", 收付方向: "贷" }, 2)).toMatchObject({ amount: 100, direction: "IN" });
    expect(parseBankTransactionRow({ 流水号: "D3", 交易日期: "2026-08-20", 金额: "100", 金额方向备注: "ignored" }, 2)).toMatchObject({ direction: "IN" });
    expect(() => parseBankTransactionRow({ 流水号: "D4", 交易日期: "2026-08-20", 金额: "100", 借贷方向: "无法识别" }, 2)).toThrow(/方向/);
  });
  it("账号优先级 options > 行内本方账号 > 空串，币种规范化大写", () => {
    const r1 = parseBankTransactionRow({ 流水号: "A1", 交易日期: "2026-08-20", 金额: "10", 本方账号: "ACCT-ROW", 币种: "usd" }, 2, { accountNo: "ACCT-OPT" });
    expect(r1).toMatchObject({ accountNo: "ACCT-OPT", currency: "USD" });
    const r2 = parseBankTransactionRow({ 流水号: "A2", 交易日期: "2026-08-20", 金额: "10", 本方账号: "ACCT-ROW" }, 2);
    expect(r2.accountNo).toBe("ACCT-ROW");
  });
  it("0 金额、超 2 位小数、非法日期仍拒绝", () => {
    expect(() => parseBankTransactionRow({ 流水号: "Z1", 交易日期: "2026-08-20", 金额: "0" }, 2)).toThrow(/金额/);
    expect(() => parseBankTransactionRow({ 流水号: "Z2", 交易日期: "2026-08-20", 金额: "100.123" }, 2)).toThrow("金额格式无效");
    expect(() => parseBankTransactionRow({ 流水号: "Z3", 交易日期: "2026-02-30", 金额: "100" }, 2)).toThrow("交易日期无效");
  });
  it("借贷分列单边为 0 视为空不参与，0/0 且无金额时拒绝", () => {
    expect(parseBankTransactionRow({ 流水号: "ZC1", 交易日期: "2026-08-20", 借方发生额: "0", 贷方发生额: "800" }, 2)).toMatchObject({ amount: 800, direction: "IN" });
    expect(parseBankTransactionRow({ 流水号: "ZC2", 交易日期: "2026-08-20", 借方发生额: "300", 贷方发生额: "0.00" }, 2)).toMatchObject({ amount: 300, direction: "OUT" });
    expect(() => parseBankTransactionRow({ 流水号: "ZC3", 交易日期: "2026-08-20", 借方发生额: "0", 贷方发生额: "0" }, 2)).toThrow(/金额/);
  });
  it("币种限制为 3-10 位字母数字并转大写", () => {
    expect(parseBankTransactionRow({ 流水号: "CU1", 交易日期: "2026-08-20", 金额: "10", 币种: "hkd" }, 2).currency).toBe("HKD");
    expect(parseBankTransactionRow({ 流水号: "CU0", 交易日期: "2026-08-20", 金额: "10" }, 2, { currency: "   " }).currency).toBe("CNY");
    expect(() => parseBankTransactionRow({ 流水号: "CU2", 交易日期: "2026-08-20", 金额: "10", 币种: "US" }, 2)).toThrow(/币种/);
    expect(() => parseBankTransactionRow({ 流水号: "CU3", 交易日期: "2026-08-20", 金额: "10", 币种: "CCCCCCCCCCCC" }, 2)).toThrow(/币种/);
    expect(() => parseBankTransactionRow({ 流水号: "CU4", 交易日期: "2026-08-20", 金额: "10", 币种: "U$D" }, 2)).toThrow(/币种/);
  });
});
