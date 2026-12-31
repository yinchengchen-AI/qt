// 合同列表 ProTable columns + request 搜索参数提取 (纯配置模块, 可被单测直接断言)
//
// 契约 (tests/unit/lib/protable-search-fields.test.ts 锁定):
//   - 可搜索列的表单字段名 = name || key || dataIndex, 必须是后端筛选键或声明的虚拟键
//     (不允许给搜索列设自定义 key —— key 会取代 dataIndex 成为表单字段名, 筛选静默失效;
//      T2 初版 "serviceTypeSearch"/"ownerUserIdSearch" 就是踩的这个坑,
//      服务类型/负责人的展示与搜索必须合并为同一列)
//   - region 是虚拟 cascader 键, extractContractSearchParams 拆成 province/city/district/town
import Link from "next/link";
import { Tag } from "antd";
import type { ProColumns } from "@ant-design/pro-components";
import { StatusTag } from "@/components/ui/status-tag";
import { CurrencyCell, DateCell } from "@/components/ui/table-cells";
import { RemoteEntitySelect } from "@/components/form/remote-entity-select";
import { BILLING_STATUS_MAP } from "@/lib/shared/enum-maps";
import { formatRegion, splitRegionPath, type RegionNode, type RegionParams } from "@/lib/shared/region";
import { resolveDictLabel } from "@/lib/shared/dict-options";

export type ContractListRow = {
  id: string;
  contractNo: string;
  customerName: string;
  customerProvince: string;
  customerCity: string;
  customerDistrict: string;
  customerTown: string;
  title: string;
  serviceType: string;
  signDate: string;
  totalAmount: string;
  invoicedAmount: number;
  paidAmount: number;
  billingStatus: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";
  ownerUserId: string;
  ownerName: string;
  ownerEmployeeNo: string;
  status: string;
};

type StatusEnum = Record<string, { text: string; status?: string }>;
type DictOption = { code: string; label: string };

export function buildContractColumns(opts: {
  isMobile: boolean;
  statusEnum: StatusEnum;
  serviceTypeDict: DictOption[];
  serviceTypeLabelMap: Record<string, string>;
  regionOptions: RegionNode[];
}): ProColumns<ContractListRow>[] {
  const { isMobile, statusEnum, serviceTypeDict, serviceTypeLabelMap, regionOptions } = opts;
  return [
    // 搜索专属列:仅在 ProTable 搜索表单里出现,数据来自 params.keyword
    { title: "关键词", dataIndex: "keyword", hideInTable: true, fieldProps: { placeholder: "合同号 / 标题 / 客户名" } },
    {
      title: "客户",
      dataIndex: "customerId",
      hideInTable: true,
      formItemRender: () => <RemoteEntitySelect entity="customer" placeholder="全部客户（按名称/编号搜索）" />
    },
    {
      title: "含历史占位合同",
      dataIndex: "includeLegacyZeroAmount",
      hideInTable: true,
      valueType: "switch",
      initialValue: false,
      fieldProps: {
        // antd Switch 的 checked 会被 ProTable 转成 true / undefined, 后端 schema 接 zod string
        // 兼容 true / 1 即可; 默认 false 列表不显示 legacy 0.01 占位合同
        checkedChildren: "显示",
        unCheckedChildren: "隐藏"
      }
    },
    {
      // 客户区域级联 (省/市/区/镇街). changeOnSelect 让用户能停在任一级, 比如只选"浙江省"
      // dataIndex="region" 只是个虚拟字段 (后端不认), 真正传给 API 的是 request 回调拆出来的 province/city/district/town
      title: "客户区域",
      dataIndex: "region",
      hideInTable: true,
      valueType: "cascader",
      fieldProps: {
        options: regionOptions,
        placeholder: "省 / 市 / 区 / 镇街",
        allowClear: true,
        changeOnSelect: true,
        // hover 展开子级 + 单击任一级即选中并收起面板 (默认 click 展开时点中间级虽已选中
        // 但面板不收起, 容易被当成"不能选中间级"); 保证省/市/区/镇街每一级都能直接查询
        expandTrigger: "hover",
        showSearch: true
      }
    },
    {
      title: "合同号",
      dataIndex: "contractNo",
      search: false,
      width: 180,
      fixed: !isMobile ? "left" : undefined,
      render: (_, r) => <Link href={`/contracts/${r.id}`}>{r.contractNo}</Link>
    },
    { title: "客户", dataIndex: "customerName", search: false, width: 180 },
    {
      title: "客户区域",
      dataIndex: "customerProvince",
      search: false,
      // 4 级拼接 (省/市/区/镇街) 最长 ~28 个汉字, 与客户页"所在地区"列同宽
      width: 240,
      ellipsis: true,
      render: (_, r) => formatRegion(r.customerProvince, r.customerCity, r.customerDistrict, r.customerTown) || "—"
    },
    {
      // 负责人: 展示与搜索合并为同一列 (表单字段名 = dataIndex = ownerUserId, 不设自定义 key);
      // 搜索用远程人员下拉, 表格展示后端解析好的姓名
      title: "负责人",
      dataIndex: "ownerUserId",
      width: 110,
      formItemRender: () => <RemoteEntitySelect entity="user" placeholder="全部负责人" />,
      render: (_, r) => r.ownerName || "—"
    },
    { title: "合同标题", dataIndex: "title", search: false, width: 240 },
    {
      // 服务类型: 展示与搜索合并为同一列 (表单字段名 = dataIndex = serviceType);
      // 表格 render 中文标签, 搜索表单是同 dataIndex 的 select
      title: "服务类型",
      dataIndex: "serviceType",
      width: 120,
      valueType: "select",
      fieldProps: {
        options: serviceTypeDict.map((d) => ({ value: d.code, label: d.label })),
        placeholder: "全部类型",
        allowClear: true
      },
      render: (_, r) => resolveDictLabel(r.serviceType, serviceTypeLabelMap)
    },
    { title: "签订日", dataIndex: "signDate", search: false, valueType: "date", width: 120, render: (_, r) => <DateCell value={r.signDate} /> },
    { title: "总额(元)", dataIndex: "totalAmount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.totalAmount} /> },
    { title: "已开票(元)", dataIndex: "invoicedAmount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.invoicedAmount} /> },
    { title: "已回款(元)", dataIndex: "paidAmount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.paidAmount} /> },
    {
      title: "开票状态",
      dataIndex: "billingStatus",
      search: false,
      width: 110,
      render: (_, r) => {
        const color = r.billingStatus === "COMPLETED" ? "success" : r.billingStatus === "IN_PROGRESS" ? "processing" : "default";
        return <Tag color={color}>{BILLING_STATUS_MAP[r.billingStatus] ?? r.billingStatus}</Tag>;
      }
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 110,
      valueEnum: statusEnum,
      render: (_, r) => <StatusTag status={r.status} domain="contract" />
    }
  ];
}

/**
 * 合同列表 request 搜索参数提取: region 虚拟 cascader 键拆成 4 个标量,
 * searchParams 供 searchRef (导出按钮) 使用; apiParams 由页面用 regionParams 自行合成
 * (页面还有 URL 下钻 regionOverrideRef 兜底逻辑, 不搬到这里)。
 */
export function extractContractSearchParams(params: Record<string, unknown>): {
  regionParams: RegionParams;
  searchParams: Record<string, unknown>;
} {
  const regionParams = splitRegionPath(params.region);
  const searchParams: Record<string, unknown> = {
    keyword: params.keyword,
    status: params.status,
    customerId: params.customerId,
    includeLegacyZeroAmount: params.includeLegacyZeroAmount,
    serviceType: params.serviceType,
    ownerUserId: params.ownerUserId,
    ...regionParams
  };
  return { regionParams, searchParams };
}
