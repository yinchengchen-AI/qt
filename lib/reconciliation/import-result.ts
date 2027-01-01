export type ImportIssueResultLike = {
  errors: Array<{ row: number; message: string }>;
  skippedRows?: Array<{ row: number; message: string }>;
};

export type ImportIssueRow = { row: number; type: "失败" | "跳过"; reason: string };

/** 对账列表“收支方向”搜索列配置：无自定义 key，保证 SchemaForm 字段名为 dataIndex ("direction")。 */
export const DIRECTION_SEARCH_COLUMN = {
  title: "收支方向",
  dataIndex: "direction",
  hideInTable: true,
  valueType: "select" as const,
  fieldProps: {
    options: [
      { label: "收入", value: "IN" },
      { label: "支出", value: "OUT" },
    ],
    allowClear: true,
    placeholder: "全部方向",
  },
};

/** 合并导入失败与跳过明细并按源行号升序，供页面预览、复制和 CSV 下载共用同一口径。 */
export function buildImportIssueRows(result: ImportIssueResultLike): ImportIssueRow[] {
  const rows: ImportIssueRow[] = [
    ...result.errors.map((e) => ({ row: e.row, type: "失败" as const, reason: e.message })),
    ...(result.skippedRows ?? []).map((s) => ({ row: s.row, type: "跳过" as const, reason: s.message })),
  ];
  return rows.sort((a, b) => a.row - b.row);
}

export function buildImportIssuePreviewRows(result: ImportIssueResultLike): Array<[number, string, string]> {
  return buildImportIssueRows(result).map((r) => [r.row, r.type, r.reason]);
}
