// 发票列表 ProTable columns + request 参数提取 (纯配置模块, 可被单测直接断言)
//
// 契约 (tests/unit/lib/protable-search-fields.test.ts 锁定):
//   - 可搜索列的表单字段名 = name || key || dataIndex, 必须是后端筛选键或声明的虚拟键
//     (不允许给搜索列设自定义 key —— key 会取代 dataIndex 成为表单字段名, 筛选静默失效)
//   - actualIssueDateRange 是虚拟 dateRange 键, extractInvoiceListParams 拆成
//     actualIssueDateFrom/To 两个标量, 虚拟键本身不进 apiParams
import Link from "next/link";
import { Tag } from "antd";
import type { ProColumns } from "@ant-design/pro-components";
import { StatusTag } from "@/components/ui/status-tag";
import { CurrencyCell, DateCell, PercentCell } from "@/components/ui/table-cells";
import { RemoteEntitySelect } from "@/components/form/remote-entity-select";
import { INVOICE_TYPE_MAP } from "@/lib/shared/enum-maps";
import { splitDateRangeValue, stripKeys } from "@/lib/shared/list-params";

export type InvoiceListRow = {
  id: string;
  // 正式号可空 (issue 前); applicationNo 申请单号始终非空
  invoiceNo: string | null;
  applicationNo: string;
  customerName: string;
  amount: string;
  taxRate: string;
  taxAmount: string;
  applyDate: string;
  actualIssueDate: string | null;
  status: string;
};

type StatusEnum = Record<string, { text: string; status?: string }>;

export function buildInvoiceColumns(opts: {
  isMobile: boolean;
  statusEnum: StatusEnum;
}): ProColumns<InvoiceListRow>[] {
  const { isMobile, statusEnum } = opts;
  return [
    // 搜索专属列:仅在 ProTable 搜索表单里出现,数据来自 params.keyword
    { title: "关键词", dataIndex: "keyword", hideInTable: true, fieldProps: { placeholder: "申请单号 / 发票号 / 合同号 / 客户名" } },
    {
      title: "合同",
      dataIndex: "contractId",
      hideInTable: true,
      formItemRender: () => <RemoteEntitySelect entity="contract" placeholder="全部合同（按编号/标题搜索）" />
    },
    {
      title: "客户",
      dataIndex: "customerId",
      hideInTable: true,
      formItemRender: () => <RemoteEntitySelect entity="customer" placeholder="全部客户（按名称/编号搜索）" />
    },
    {
      title: "发票类型",
      dataIndex: "invoiceType",
      hideInTable: true,
      valueType: "select",
      fieldProps: {
        options: Object.entries(INVOICE_TYPE_MAP).map(([value, label]) => ({ value, label })),
        placeholder: "全部类型",
        allowClear: true
      }
    },
    {
      // 实际开票日范围: valueType:dateRange 返回 [start,end], extractInvoiceListParams 拆成 actualIssueDateFrom/To
      title: "实际开票日",
      dataIndex: "actualIssueDateRange",
      hideInTable: true,
      valueType: "dateRange",
      fieldProps: { placeholder: ["开始日期", "结束日期"] }
    },
    {
      title: "发票号",
      dataIndex: "invoiceNo",
      search: false,
      width: 200,
      fixed: !isMobile ? "left" : undefined,
      render: (_, r) =>
        r.invoiceNo ? (
          <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.4 }}>
            <Link href={`/invoices/${r.id}`}>{r.invoiceNo}</Link>
            <span style={{ fontSize: 12, color: "var(--qt-text-hint)" }}>{r.applicationNo}</span>
          </div>
        ) : (
          <span>
            <Link href={`/invoices/${r.id}`}>{r.applicationNo}</Link>{" "}
            <Tag color="gold" style={{ marginLeft: 4 }}>待开具</Tag>
          </span>
        )
    },
    { title: "客户", dataIndex: "customerName", search: false, width: 180 },
    { title: "金额(含税)", dataIndex: "amount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.amount} /> },
    { title: "税率", dataIndex: "taxRate", search: false, width: 80, render: (_, r) => <PercentCell value={r.taxRate} /> },
    { title: "税额", dataIndex: "taxAmount", search: false, width: 120, render: (_, r) => <CurrencyCell value={r.taxAmount} /> },
    { title: "申请日", dataIndex: "applyDate", search: false, valueType: "date", width: 120, render: (_, r) => <DateCell value={r.applyDate} /> },
    { title: "实际开票日", dataIndex: "actualIssueDate", search: false, valueType: "date", width: 120, render: (_, r) => <DateCell value={r.actualIssueDate} /> },
    {
      title: "状态",
      dataIndex: "status",
      width: 100,
      valueEnum: statusEnum,
      render: (_, r) => <StatusTag status={r.status} domain="invoice" />
    }
  ];
}

/**
 * 发票列表 request 参数提取: dateRange 虚拟键拆标量, 输出列表请求参数与导出参数 (searchRef)。
 * 页面 request 回调与导出按钮共用同一提取, 保证筛选/分页/导出三处参数一致。
 */
export function extractInvoiceListParams(params: Record<string, unknown>): {
  apiParams: Record<string, unknown>;
  exportParams: Record<string, unknown>;
} {
  const issueRange = splitDateRangeValue(params.actualIssueDateRange);
  const apiParams = stripKeys(
    {
      ...params,
      actualIssueDateFrom: issueRange.from,
      actualIssueDateTo: issueRange.to
    },
    ["actualIssueDateRange"]
  );
  const exportParams: Record<string, unknown> = {
    keyword: params.keyword,
    status: params.status,
    contractId: params.contractId,
    customerId: params.customerId,
    invoiceType: params.invoiceType,
    actualIssueDateFrom: issueRange.from,
    actualIssueDateTo: issueRange.to
  };
  return { apiParams, exportParams };
}
