// ProTable 搜索字段名契约测试 (T2 Fix Round 1)
//
// 背景 bug: 搜索列自定义 key ("serviceTypeSearch" 等) 在 SchemaForm 里会按
// `name || key || dataIndex` 生成表单字段名, 导致 request 收到 serviceTypeSearch
// 而不是 serviceType —— 控件看似可用实际不过滤, 纯 helper/service 测试全绿也抓不住。
//
// 本测试直接对三个列表页的真实 columns 配置 (抽出的纯 builder) 按 SchemaForm 同一条
// 规则计算每个可搜索列的表单字段名, 断言:
//   1) 每个字段名 ∈ KNOWN_KEYS (后端 schema 反射) ∪ 声明的虚拟键 (request 回调里拆掉的)
//   2) 可搜索列之间不产生重复字段名
//   3) 合同 serviceType/ownerUserId、回款 method、发票 invoiceType 等关键筛选字段名精确存在
//   4) 页面 request 用的提取函数产出正确的标量参数 (dateRange 拆开、开关序列化、虚拟键不进参数)
import { describe, it, expect } from "vitest";
import type { ProColumns } from "@ant-design/pro-components";
import { KNOWN_KEYS } from "@/lib/client/use-list-request";
import { buildContractColumns, extractContractSearchParams } from "@/app/(app)/contracts/_components/contract-list-columns";
import { buildPaymentColumns, extractPaymentListParams } from "@/app/(app)/payments/_components/payment-list-columns";
import { buildInvoiceColumns, extractInvoiceListParams } from "@/app/(app)/invoices/_components/invoice-list-columns";

// request 回调里拆成标量、不直接发给后端的虚拟搜索键 (dateRange 数组 / cascader 路径)
const VIRTUAL_KEYS = new Set(["region", "receivedAtRange", "actualIssueDateRange"]);

type AnyCol = ProColumns<never> & { name?: string };

/** 与 pro-components SchemaForm 同一条字段名规则: name || key || dataIndex */
function formFieldName(col: AnyCol): string | undefined {
  const raw = col.name ?? col.key ?? col.dataIndex;
  return typeof raw === "string" ? raw : undefined;
}

function searchableFieldNames(columns: AnyCol[]): string[] {
  return columns
    .filter((c) => c.search !== false)
    .map((c) => formFieldName(c))
    .filter((n): n is string => Boolean(n));
}

const statusEnum = { ACTIVE: { text: "生效中", status: "Default" } };
const dict = [
  { code: "SECURITY_EVAL", label: "安全评估" },
  { code: "OTHER", label: "其他" }
];

const contractCols = buildContractColumns({
  isMobile: false,
  statusEnum,
  serviceTypeDict: dict,
  serviceTypeLabelMap: { SECURITY_EVAL: "安全评估" },
  regionOptions: []
}) as AnyCol[];

const paymentCols = buildPaymentColumns({
  isMobile: false,
  statusEnum,
  methodDict: [{ code: "BANK_TRANSFER", label: "银行转账" }, { code: "CASH", label: "现金" }]
}) as AnyCol[];

const invoiceCols = buildInvoiceColumns({
  isMobile: false,
  statusEnum
}) as AnyCol[];

describe.each([
  ["合同", contractCols],
  ["回款", paymentCols],
  ["发票", invoiceCols]
])("%s列表可搜索列字段名", (_label, cols) => {
  it("每个可搜索列的表单字段名 ∈ KNOWN_KEYS ∪ 虚拟键", () => {
    for (const name of searchableFieldNames(cols)) {
      expect(
        KNOWN_KEYS.has(name) || VIRTUAL_KEYS.has(name),
        `字段名 ${name} 既不是后端筛选键也不是声明的虚拟键 (是否误设了自定义 key?)`
      ).toBe(true);
    }
  });

  it("可搜索列之间没有重复字段名", () => {
    const names = searchableFieldNames(cols);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("关键筛选字段名精确存在 (与后端参数名一致)", () => {
  it("合同: serviceType / ownerUserId", () => {
    const names = searchableFieldNames(contractCols);
    expect(names).toContain("serviceType");
    expect(names).toContain("ownerUserId");
    expect(names).not.toContain("serviceTypeSearch");
    expect(names).not.toContain("ownerUserIdSearch");
  });

  it("回款: method / customerId / includeSystemPlans", () => {
    const names = searchableFieldNames(paymentCols);
    expect(names).toContain("method");
    expect(names).toContain("customerId");
    expect(names).toContain("includeSystemPlans");
    expect(names).not.toContain("methodSearch");
  });

  it("发票: invoiceType / customerId", () => {
    const names = searchableFieldNames(invoiceCols);
    expect(names).toContain("invoiceType");
    expect(names).toContain("customerId");
  });
});

describe("request 参数提取 (页面真实使用的函数)", () => {
  it("回款: dateRange 拆标量、开关序列化、虚拟键不进 apiParams", () => {
    const { apiParams, exportParams } = extractPaymentListParams({
      keyword: "k",
      method: "CASH",
      receivedAtRange: ["2026-01-01", "2026-01-31"],
      includeSystemPlans: undefined
    });
    expect(apiParams.receivedAtFrom).toBe("2026-01-01");
    expect(apiParams.receivedAtTo).toBe("2026-01-31");
    expect(apiParams).not.toHaveProperty("receivedAtRange");
    expect(apiParams.includeSystemPlans).toBe("false");
    expect(apiParams.method).toBe("CASH");
    expect(exportParams.receivedAtFrom).toBe("2026-01-01");
    expect(exportParams.includeSystemPlans).toBe("false");
    expect(exportParams.method).toBe("CASH");
  });

  it("回款: 开关打开时传 'true'", () => {
    const { apiParams } = extractPaymentListParams({ includeSystemPlans: true });
    expect(apiParams.includeSystemPlans).toBe("true");
  });

  it("发票: dateRange 拆标量、虚拟键不进 apiParams", () => {
    const { apiParams, exportParams } = extractInvoiceListParams({
      invoiceType: "VAT_ELECTRONIC",
      actualIssueDateRange: ["2026-02-01", "2026-02-28"]
    });
    expect(apiParams.actualIssueDateFrom).toBe("2026-02-01");
    expect(apiParams.actualIssueDateTo).toBe("2026-02-28");
    expect(apiParams).not.toHaveProperty("actualIssueDateRange");
    expect(exportParams.invoiceType).toBe("VAT_ELECTRONIC");
  });

  it("合同: serviceType/ownerUserId 透传, region 路径拆成 4 个标量", () => {
    const { searchParams, regionParams } = extractContractSearchParams({
      keyword: "k",
      serviceType: "SECURITY_EVAL",
      ownerUserId: "u-1",
      region: ["浙江省", "杭州市"]
    });
    expect(searchParams.serviceType).toBe("SECURITY_EVAL");
    expect(searchParams.ownerUserId).toBe("u-1");
    expect(searchParams).not.toHaveProperty("region");
    expect(regionParams).toEqual({ province: "浙江省", city: "杭州市", district: undefined, town: undefined });
    expect(searchParams.province).toBe("浙江省");
  });
});
