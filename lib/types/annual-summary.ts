import type { AgingBucket } from "@/lib/statistics/ui";

export type AnnualScope = "COMPANY" | "PERSONAL";

export type AnnualOverview = {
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

export type AnnualYoY = {
  contractAmount: number | null;
  invoiceAmount: number | null;
  paymentAmount: number | null;
  contractCount: number | null;
  newCustomers: number | null;
};

export type AnnualSeriesItem = {
  month: string;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type AnnualOwnerRow = {
  key: string;
  name: string;
  employeeNo: string | null;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type AnnualCustomerRow = {
  key: string;
  name: string;
  code: string | null;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type AnnualRegionRow = {
  key: string;
  name: string;
  district: string | null;
  town: string | null;
  customerCount: number;
  contractCount: number;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type AnnualServiceTypeRow = {
  key: string;
  label: string;
  contractCount: number;
  contractAmount: number;
};

export type AnnualAgingCustomerRow = {
  key: string;
  name: string;
  totalReceivable: number;
  over90Amount: number;
  invoiceCount: number;
};

export type AnnualAgingData = {
  buckets: Record<AgingBucket, number>;
  totalReceivable: number;
  over90Amount: number;
  over90Ratio: number;
  dataQualityExcludedAmount: number;
  dataQualityExcludedInvoiceCount: number;
  customers: AnnualAgingCustomerRow[];
};

export type AnnualSummaryData = {
  year: number;
  scope: AnnualScope;
  scopeLabel: string;
  generatedAt: string;
  isCurrentYear: boolean;
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  overview: AnnualOverview;
  previousOverview: AnnualOverview;
  yoy: AnnualYoY;
  series: AnnualSeriesItem[];
  team: AnnualOwnerRow[] | null;
  customers: AnnualCustomerRow[];
  regions: AnnualRegionRow[];
  customerStats: {
    newCount: number;
    previousNewCount: number;
    activeCount: number;
    top5Concentration: number;
  };
  contractStats: {
    newCount: number;
    renewalCount: number;
    renewalAmount: number;
    byServiceType: AnnualServiceTypeRow[];
  };
  aging: AnnualAgingData;
  historicalNote: string;
};
