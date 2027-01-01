export type AnnualReviewAction = "start" | "complete" | "optOut";

export type AnnualReviewStateSnapshot = {
  startedAt: string | null;
  completedAt: string | null;
  optOut: boolean;
};

export type AnnualReviewPromptData = {
  reviewYear: number;
  campaignYear: number;
  inWindow: boolean;
  windowStart: string;
  windowEnd: string;
  canView: boolean;
  shouldPrompt: boolean;
  showMenuEntry: boolean;
  state: AnnualReviewStateSnapshot;
};

export type AnnualReviewStateUpdateResult = {
  reviewYear: number;
  state: AnnualReviewStateSnapshot;
};

export type AnnualReviewMonthPoint = {
  month: string;
  contractAmount: number;
  invoiceAmount: number;
  paymentAmount: number;
};

export type AnnualReviewServiceSlice = {
  label: string;
  contractCount: number;
  contractAmount: number;
  share: number;
};

export type AnnualReviewRegionRow = {
  district: string;
  customerCount: number;
  contractCount: number;
  contractAmount: number;
  share: number;
};

export type AnnualReviewRankRow = {
  name: string;
  contractCount: number;
  contractAmount: number;
  share: number;
};

export type AnnualReviewQuarterPayment = {
  quarter: "Q1" | "Q2" | "Q3" | "Q4";
  amount: number;
};

export type AnnualReviewAging = {
  buckets: { "0-30": number; "31-60": number; "61-90": number; "90+": number };
  totalOverdueAmount: number;
  over90Amount: number;
  over90Ratio: number;
  overdueInvoiceCount: number;
  dataQualityExcludedAmount: number;
  dataQualityExcludedInvoiceCount: number;
};

export type AnnualReviewData = {
  year: number;
  companyName: string;
  scope: "COMPANY";
  scopeLabel: string;
  generatedAt: string;
  range: { from: string; to: string };
  viewer: { name: string; canSeeNamedRankings: boolean };
  kpis: {
    contractAmount: number;
    contractCount: number;
    contractYoy: number | null;
    contractCountYoy: number | null;
    invoiceAmount: number;
    invoiceCount: number;
    invoiceYoy: number | null;
    paymentAmount: number;
    paymentCount: number;
    paymentYoy: number | null;
  };
  series: AnnualReviewMonthPoint[];
  highlights: {
    peakContractMonth: { month: string; amount: number; count: number } | null;
    peakInvoiceMonth: { month: string; amount: number } | null;
    peakPaymentMonth: { month: string; amount: number } | null;
    peakSignDay: { date: string; amount: number; count: number } | null;
  };
  customers: {
    activeCount: number;
    firstSignCount: number;
    previousFirstSignCount: number;
    existingCount: number;
    firstSignYoy: number | null;
    top5Concentration: number;
    avgContractAmountPerCustomer: number;
  };
  serviceTypes: AnnualReviewServiceSlice[];
  regions: AnnualReviewRegionRow[];
  regionSummary: {
    cityCount: number;
    districtCount: number;
    top2Share: number;
  };
  teams: {
    ownerCount: number;
    top5Share: number;
    topOwners: AnnualReviewRankRow[] | null;
  };
  topCustomers: AnnualReviewRankRow[] | null;
  payment: {
    quarterly: AnnualReviewQuarterPayment[];
    bankTransferShare: number | null;
  };
  aging: AnnualReviewAging;
  narrative: {
    keywords: string[];
    summaryLine: string;
    nextFocus: string;
  };
  notes: {
    historicalNote: string;
    paymentNote: string;
    newCustomerNote: string;
    overdueNote: string;
  };
};
