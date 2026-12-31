// 发票列表导出列定义 (GET /api/invoices/export)
// 抽成独立模块以便单测锁列映射 (tests/unit/server/invoice-export-columns.test.ts):
//   - "申请单号"独立列取 applicationNo (系统生成, 始终非空)
//   - "发票号"只填正式号 invoiceNo, 未开正式号留空 (不回填申请单号)
//   - "合同号"取 listInvoices 拍平的 contractNo
//   - "到期日"与申请日/实际开票日同一 formatDate 口径
import type { ExcelColumn } from "@/server/services/export/excel";
import {
  INVOICE_TYPE_MAP,
  TITLE_TYPE_MAP,
  INVOICE_STATUS_MAP
} from "@/lib/shared/enum-maps";
import { formatDate } from "@/lib/shared/format";

export const INVOICE_EXPORT_COLUMNS: ExcelColumn<Record<string, unknown>>[] = [
  { header: "申请单号", key: "applicationNo", width: 22 },
  {
    header: "发票号",
    key: "invoiceNo",
    width: 22,
    // 正式号可空 (issue 前): 未开正式号留空, 不把申请单号重复填进发票号列
    formatter: (v) => (v as string | null) ?? ""
  },
  { header: "客户", key: "customerName", width: 24 },
  { header: "合同号", key: "contractNo", width: 22 },
  {
    header: "发票类型",
    key: "invoiceType",
    width: 16,
    formatter: (v) =>
      v ? (INVOICE_TYPE_MAP[v as string] ?? (v as string)) : ""
  },
  {
    header: "含税金额",
    key: "amount",
    width: 14,
    formatter: (v) =>
      v != null && v !== "" ? Number(v).toFixed(2) : ""
  },
  {
    header: "税率",
    key: "taxRate",
    width: 10,
    formatter: (v) =>
      v != null && v !== "" ? (Number(v) * 100).toFixed(2) + "%" : ""
  },
  {
    header: "税额",
    key: "taxAmount",
    width: 14,
    formatter: (v) =>
      v != null && v !== "" ? Number(v).toFixed(2) : ""
  },
  {
    header: "不含税金额",
    key: "amountExcludingTax",
    width: 14,
    formatter: (v) =>
      v != null && v !== "" ? Number(v).toFixed(2) : ""
  },
  {
    header: "抬头类型",
    key: "titleType",
    width: 10,
    formatter: (v) =>
      v ? (TITLE_TYPE_MAP[v as string] ?? (v as string)) : ""
  },
  { header: "抬头名称", key: "titleName", width: 24 },
  { header: "税号", key: "taxNo", width: 22 },
  {
    header: "申请日",
    key: "applyDate",
    width: 14,
    formatter: (v) =>
      v ? formatDate(v as string) : ""
  },
  {
    header: "实际开票日",
    key: "actualIssueDate",
    width: 14,
    formatter: (v) =>
      v ? formatDate(v as string) : ""
  },
  {
    header: "到期日",
    key: "dueDate",
    width: 14,
    formatter: (v) =>
      v ? formatDate(v as string) : ""
  },
  {
    header: "状态",
    key: "status",
    width: 10,
    formatter: (v) =>
      v ? (INVOICE_STATUS_MAP[v as string] ?? (v as string)) : ""
  }
];
