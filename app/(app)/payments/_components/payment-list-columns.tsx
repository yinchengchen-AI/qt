// 回款列表 ProTable columns + request 参数提取 (纯配置模块, 可被单测直接断言)
//
// 契约 (tests/unit/lib/protable-search-fields.test.ts 锁定):
//   - 可搜索列的表单字段名 = name || key || dataIndex, 必须是后端筛选键或声明的虚拟键
//     (不允许给搜索列设自定义 key —— key 会取代 dataIndex 成为表单字段名, 筛选静默失效;
//      T2 初版 "methodSearch" 就是踩的这个坑, 枚举筛选列展示与搜索必须合并为同一列)
//   - receivedAtRange 是虚拟 dateRange 键, extractPaymentListParams 拆成 receivedAtFrom/To
//   - "显示系统预建计划"开关统一序列化为显式 "true"/"false"
import Link from "next/link";
import type { ProColumns } from "@ant-design/pro-components";
import { StatusTag } from "@/components/ui/status-tag";
import { CurrencyCell, DateTimeCell } from "@/components/ui/table-cells";
import { RemoteEntitySelect } from "@/components/form/remote-entity-select";
import { splitDateRangeValue, boolFlagParam, stripKeys } from "@/lib/shared/list-params";

export type PaymentListRow = {
  id: string;
  paymentNo: string;
  contractId: string;
  amount: string;
  method: string;
  receivedAt: string;
  bankRefNo: string;
  status: string;
  // 关联合同"上下文"(后端 list 已带出); 仅供"合同"列渲染合同号/标题/服务类型, 不含 deliverables
  contract?: { contractNo: string; title?: string | null; serviceType?: string | null } | null;
};

type StatusEnum = Record<string, { text: string; status?: string }>;
type DictOption = { code: string; label: string };

export function buildPaymentColumns(opts: {
  isMobile: boolean;
  statusEnum: StatusEnum;
  methodDict: DictOption[];
}): ProColumns<PaymentListRow>[] {
  const { isMobile, statusEnum, methodDict } = opts;
  return [
    // 搜索专属列:仅在 ProTable 搜索表单里出现,数据来自 params.keyword
    { title: "关键词", dataIndex: "keyword", hideInTable: true, fieldProps: { placeholder: "回款号 / 银行流水号 / 客户名称" } },
    {
      title: "合同",
      dataIndex: "contractId",
      hideInTable: true,
      formItemRender: () => <RemoteEntitySelect entity="contract" placeholder="全部合同（按编号/标题搜索）" />
    },
    {
      title: "发票",
      dataIndex: "invoiceId",
      hideInTable: true,
      formItemRender: () => <RemoteEntitySelect entity="invoice" placeholder="全部已开发票（按发票号搜索）" />
    },
    {
      title: "客户",
      dataIndex: "customerId",
      hideInTable: true,
      formItemRender: () => <RemoteEntitySelect entity="customer" placeholder="全部客户（按名称/编号搜索）" />
    },
    {
      // 到账日范围: valueType:dateRange 返回 [start,end], extractPaymentListParams 拆成 receivedAtFrom/To
      title: "到账日",
      dataIndex: "receivedAtRange",
      hideInTable: true,
      valueType: "dateRange",
      fieldProps: { placeholder: ["开始日期", "结束日期"] }
    },
    {
      // 系统预建计划 (开票自动创建的预建行) 默认隐藏, 打开才显示;
      // 关闭时列表请求与导出都显式传 includeSystemPlans=false
      title: "显示系统预建计划",
      dataIndex: "includeSystemPlans",
      hideInTable: true,
      valueType: "switch",
      initialValue: false,
      fieldProps: {
        checkedChildren: "显示",
        unCheckedChildren: "隐藏"
      }
    },
    {
      title: "回款号",
      dataIndex: "paymentNo",
      search: false,
      width: 200,
      fixed: !isMobile ? "left" : undefined,
      render: (_, r) => <Link href={`/payments/${r.id}`}>{r.paymentNo}</Link>
    },
    { title: "金额", dataIndex: "amount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.amount} /> },
    {
      // 枚举筛选列展示与搜索合并为同一列: 表格 render 中文标签, 搜索表单是同 dataIndex 的 select
      // (不设自定义 key, 表单字段名 = dataIndex = method)
      title: "方式",
      dataIndex: "method",
      width: 100,
      valueType: "select",
      fieldProps: {
        options: methodDict.map((d) => ({ value: d.code, label: d.label })),
        placeholder: "全部方式",
        allowClear: true
      },
      render: (_, r) => methodDict.find((d) => d.code === r.method)?.label ?? r.method
    },
    { title: "到账日", dataIndex: "receivedAt", search: false, valueType: "dateTime", width: 180, render: (_, r) => <DateTimeCell value={r.receivedAt} /> },
    { title: "银行流水号", dataIndex: "bankRefNo", search: false, width: 200 },
    {
      // 合同上下文: 合同号(可跳转) + 标题 + 服务类型; 不掺杂交付物
      title: "合同",
      dataIndex: ["contract", "contractNo"],
      search: false,
      width: 240,
      render: (_: unknown, r: PaymentListRow) => {
        const c = r.contract;
        if (!c) return <span style={{ color: "var(--qt-text-disabled)" }}>—</span>;
        return (
          <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.4 }}>
            <Link href={`/contracts/${r.contractId}`}>{c.contractNo}</Link>
            {c.title && <span style={{ fontSize: 12, color: "var(--qt-text-hint)" }}>{c.title}</span>}
          </div>
        );
      }
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 100,
      valueEnum: statusEnum,
      render: (_, r) => <StatusTag status={r.status} domain="payment" />
    }
  ];
}

/**
 * 回款列表 request 参数提取: dateRange 拆标量 + 预建计划开关系列化,
 * 输出列表请求参数与导出参数 (searchRef), 筛选/分页/导出三处一致。
 */
export function extractPaymentListParams(params: Record<string, unknown>): {
  apiParams: Record<string, unknown>;
  exportParams: Record<string, unknown>;
} {
  const receivedRange = splitDateRangeValue(params.receivedAtRange);
  const includeSystemPlans = boolFlagParam(params.includeSystemPlans);
  const apiParams = stripKeys(
    {
      ...params,
      receivedAtFrom: receivedRange.from,
      receivedAtTo: receivedRange.to,
      includeSystemPlans
    },
    ["receivedAtRange"]
  );
  const exportParams: Record<string, unknown> = {
    keyword: params.keyword,
    status: params.status,
    contractId: params.contractId,
    invoiceId: params.invoiceId,
    method: params.method,
    customerId: params.customerId,
    receivedAtFrom: receivedRange.from,
    receivedAtTo: receivedRange.to,
    includeSystemPlans
  };
  return { apiParams, exportParams };
}
