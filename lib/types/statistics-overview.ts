import type { RangePreset } from "@/lib/shared/date-range";
import type {
  DashboardFlowKpi,
  DashboardScope,
  DashboardSummary,
  DashboardTrendGranularity,
  DashboardTrendPoint
} from "./dashboard";

export type StatsOverviewInput = {
  preset?: RangePreset;
  /** range 作为 preset 的兼容别名；两者同时传入且不一致时返回 400 */
  range?: RangePreset;
  from?: string;
  to?: string;
};

export type StatsCohortConversion = {
  contractCount: number;
  contractAmount: number;
  invoicedAmount: number;
  paidAmount: number;
  invoiceCoverageRate: number | null;
  paymentAchievementRate: number | null;
  invoicedPaymentRatio: number | null;
  asOf: string;
  note: string;
};

export type RegionBreakdownItem = {
  key: string;
  label: string;
  district: string | null;
  town: string | null;
  contractCount: number;
  dealCustomerCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type CustomerRankItem = {
  customerId: string | null;
  isOther: boolean;
  name: string;
  code: string;
  regionLabel: string;
  district: string | null;
  town: string | null;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type CustomerProfileSlice = {
  key: string | null;
  label: string;
  count: number;
};

export type StatsOverviewData = {
  meta: {
    generatedAt: string;
    asOf: string;
    scope: DashboardScope;
    scopeLabel: string;
    rowRestricted: boolean;
  };
  period: DashboardSummary["period"];
  granularityLabel: string;
  flow: {
    contract: DashboardFlowKpi;
    invoice: DashboardFlowKpi & { negativeCount: number };
    payment: DashboardFlowKpi;
  };
  receivables: DashboardSummary["receivables"];
  conversion: StatsCohortConversion;
  customers: { total: number; newInRange: number };
  trendGranularity: DashboardTrendGranularity;
  trend: DashboardTrendPoint[];
  breakdown: {
    regions: RegionBreakdownItem[];
    customerRankings: {
      contract: CustomerRankItem[];
      invoice: CustomerRankItem[];
      payment: CustomerRankItem[];
    };
  };
  customerProfile: {
    total: number;
    byScale: CustomerProfileSlice[];
    byType: CustomerProfileSlice[];
  };
  /** 以下为向后兼容保留的 legacy 字段；页面不消费其中的跨期比值 */
  overview: {
    contractAmount: number;
    invoiceAmount: number;
    paymentAmount: number;
    unpaidAmount: number;
    invoiceRate: number;
    paymentRate: number;
    contractCount: number;
    invoiceCount: number;
    paymentCount: number;
  };
  series: { month: string; contractAmount: number; invoiceAmount: number; paymentAmount: number }[];
  distribution: {
    byScale: CustomerProfileSlice[];
    byType: CustomerProfileSlice[];
  };
  townDistribution: { town: string | null; count: number }[];
};
