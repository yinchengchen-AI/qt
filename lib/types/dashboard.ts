import type { RangePreset } from "@/lib/shared/date-range";
import type { ReceivablePosition } from "@/lib/types/aging";

export type DashboardScope = "COMPANY" | "PERSONAL";
export type DashboardPeriodPreset = RangePreset | "custom";

export type DashboardFlowKpi = {
  amount: number;
  count: number;
  previousAmount: number;
  previousCount: number;
  /** 百分数数值（如 12.34 表示 +12.34%）；上期基数 <= 0 时为 null */
  growthRate: number | null;
  countGrowthRate: number | null;
};

export const DASHBOARD_DRILLDOWN_TYPES = [
  "contract-sign",
  "invoice-issued",
  "payment-received",
  "active-contract",
  "receivable",
  "invoice-pending-review",
  "contract-overdue",
  "contract-expiring",
  "contract-uninvoiced"
] as const;
export type DashboardDrilldownType = (typeof DASHBOARD_DRILLDOWN_TYPES)[number];

export const DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS = [
  "all",
  "overdue",
  "not-due",
  "dq",
  "0-30",
  "31-60",
  "61-90",
  "90+"
] as const;
export type DashboardReceivableDrilldownBucket = (typeof DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS)[number];

export type DashboardActionKey =
  | "overdue-receivable"
  | "contract-overdue"
  | "invoice-pending-review"
  | "contract-uninvoiced"
  | "contract-expiring";

export type DashboardActionItem = {
  key: DashboardActionKey;
  severity: "critical" | "warning" | "info";
  title: string;
  count: number;
  amount: number;
  unit: "张" | "份";
  hint: string;
  drilldownType: DashboardDrilldownType;
  drilldownBucket?: DashboardReceivableDrilldownBucket;
};

export type DashboardTrendGranularity = "day" | "week" | "month";

export type DashboardTrendPoint = {
  label: string;
  start: string;
  end: string;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type DashboardTopCustomer = {
  id: string;
  name: string;
  code: string;
  contractCount: number;
  contractAmount: number;
  paymentAmount: number;
};

/** Dashboard 页面内部 BFF 契约：严格区分区间流量与时点存量。 */
export type DashboardSummary = {
  meta: {
    generatedAt: string;
    scope: DashboardScope;
    scopeLabel: string;
    rowRestricted: boolean;
    basis: "due";
  };
  period: {
    /** 与前端请求选择一一对应，用于识别 keepPreviousData 下的跨期陈旧数据 */
    key: string;
    preset: DashboardPeriodPreset;
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
    comparisonLabel: string;
  };
  flow: {
    contract: DashboardFlowKpi;
    invoice: DashboardFlowKpi & { negativeCount: number };
    payment: DashboardFlowKpi;
  };
  customers: { total: number; newInRange: number };
  receivables: Omit<ReceivablePosition, "basisUsed"> & { asOf: string };
  fulfillment: {
    activeContractCount: number;
    activeContractAmount: number;
    invoicedAmount: number;
    paidAmount: number;
    invoiceProgress: number;
    paymentProgress: number;
  };
  /** 按固定优先级返回全部候选行动项，前端只展示 count > 0 的项 */
  actions: DashboardActionItem[];
  trendGranularity: DashboardTrendGranularity;
  trend: DashboardTrendPoint[];
  topCustomers: {
    byContract: DashboardTopCustomer[];
    byPayment: DashboardTopCustomer[];
  };
};

export type DashboardDrilldownItem = {
  id: string;
  href: string;
  code: string;
  title: string;
  customerName: string | null;
  contractNo: string | null;
  /** 计入 totalAmount 的本行金额 */
  amount: number;
  /** 应收类票面金额 */
  faceAmount: number | null;
  date: string | null;
  status: string | null;
  statusDomain: "contract" | "invoice" | "payment" | null;
  daysOverdue: number | null;
  daysUntilDue: number | null;
  invoicedAmount: number | null;
  paidAmount: number | null;
};

export type DashboardDrilldownResult = {
  type: DashboardDrilldownType;
  bucket: DashboardReceivableDrilldownBucket | null;
  title: string;
  basisText: string;
  scopeLabel: string;
  range: { from: string; to: string } | null;
  asOf: string;
  totalCount: number;
  totalAmount: number;
  amountLabel: string;
  page: number;
  pageSize: number;
  items: DashboardDrilldownItem[];
};
