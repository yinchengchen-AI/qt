import { DIRECTION_SEARCH_COLUMN } from "./import-result";

export const MATCH_STATUS_OPTIONS = [
  { value: "UNMATCHED", label: "待匹配（无建议）" },
  { value: "SUGGESTED", label: "建议匹配" },
  { value: "AUTO_MATCHED", label: "自动匹配" },
  { value: "CONFIRMED_MATCHED", label: "已确认" },
  { value: "MANUAL_MATCHED", label: "手动匹配" },
  { value: "IGNORED", label: "已忽略" },
];

/**
 * 对账 ProTable 搜索专用列（hideInTable: true）。
 * 全部不设自定义 key，保证 SchemaForm 的字段名 = name || key || dataIndex 与列表 Zod 查询键一致。
 */
export const RECONCILIATION_SEARCH_ONLY_COLUMNS = [
  {
    title: "关键词",
    dataIndex: "keyword",
    hideInTable: true,
    fieldProps: { placeholder: "流水号 / 对方户名 / 摘要" },
  },
  {
    title: "匹配状态",
    dataIndex: "matchStatus",
    hideInTable: true,
    valueType: "select" as const,
    fieldProps: {
      options: MATCH_STATUS_OPTIONS,
      allowClear: true,
      placeholder: "全部状态",
    },
  },
  DIRECTION_SEARCH_COLUMN,
];
