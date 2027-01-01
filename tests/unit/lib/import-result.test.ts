import { describe, expect, it } from "vitest";
import { buildImportIssueRows, buildImportIssuePreviewRows } from "@/lib/reconciliation/import-result";

describe("银行导入结果明细合并", () => {
  const result = {
    errors: [
      { row: 9, message: '金额格式无效 "abc,10"' },
      { row: 3, message: "交易日期无效" },
    ],
    skippedRows: [
      { row: 5, message: "与第 2 行重复，已跳过" },
      { row: 7, message: "已存在，已跳过" },
    ],
  };

  it("错误与跳过合并按原始行号升序，类型区分失败/跳过", () => {
    const rows = buildImportIssueRows(result);
    expect(rows).toEqual([
      { row: 3, type: "失败", reason: "交易日期无效" },
      { row: 5, type: "跳过", reason: "与第 2 行重复，已跳过" },
      { row: 7, type: "跳过", reason: "已存在，已跳过" },
      { row: 9, type: "失败", reason: '金额格式无效 "abc,10"' },
    ]);
    expect(buildImportIssuePreviewRows(result)).toEqual(rows.map((r) => [r.row, r.type, r.reason]));
  });

  it("只有跳过或只有失败也能生成明细行，空数组安全返回空", () => {
    expect(buildImportIssueRows({ errors: [], skippedRows: [{ row: 2, message: "重复" }] })).toEqual([
      { row: 2, type: "跳过", reason: "重复" },
    ]);
    expect(buildImportIssueRows({ errors: [], skippedRows: [] })).toEqual([]);
    expect(buildImportIssueRows({ errors: [], skippedRows: undefined })).toEqual([]);
  });
  it("对账方向搜索列字段名遵循 SchemaForm name || key || dataIndex 规则且无自定义 key", async () => {
    const m = await import("@/lib/reconciliation/import-result");
    const col = (m as Record<string, unknown>).DIRECTION_SEARCH_COLUMN as Record<string, unknown> | undefined;
    expect(col).toBeDefined();
    const fieldName = (col!.name ?? col!.key ?? col!.dataIndex) as string;
    expect(fieldName).toBe("direction");
    expect(col!.key).toBeUndefined();
    expect(col!.hideInTable).toBe(true);
  });
});
