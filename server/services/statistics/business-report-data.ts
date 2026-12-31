import type { DateRange } from "@/lib/shared/date-range";
import type { SessionUser } from "@/lib/types/session";
import type { ReceivablePosition } from "@/lib/types/aging";
import type {
  AnnualOverview,
  AnnualSummaryData,
  AnnualYoY
} from "@/lib/types/annual-summary";
import {
  getInvoiceAging,
  getOverview,
  getTimeSeries,
  type AgingResult
} from "@/server/services/statistics";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";

export type AnnualAiPayload = {
  year: number;
  isCurrentYear: boolean;
  previousOverview: AnnualOverview;
  yoy: AnnualYoY;
  customerStats: AnnualSummaryData["customerStats"];
  contractStats: AnnualSummaryData["contractStats"];
};

export type BusinessReportData = {
  range: DateRange;
  overview: Awaited<ReturnType<typeof getOverview>>;
  aging: {
    buckets: AgingResult["buckets"];
    totalReceivable: number;
    over90Amount: number;
    over90Ratio: number;
    dataQualityExcludedAmount: number;
    dataQualityExcludedInvoiceCount: number;
    /** 非年度时点应收的三类互斥拆分（固定到期基准）；年度历史快照不提供 */
    position?: ReceivablePosition;
  };
  series?: Awaited<ReturnType<typeof getTimeSeries>>;
  annual?: AnnualAiPayload;
};

export async function collectBusinessReportData(
  user: SessionUser,
  range: DateRange
): Promise<BusinessReportData> {
  const [overview, aging, series] = await Promise.all([
    getOverview(user, range),
    getInvoiceAging(user, { basis: "due", page: 1, pageSize: 1, sort: "daysOverdue:desc" }),
    getTimeSeries(user, range)
  ]);

  return {
    range,
    overview,
    aging: {
      buckets: aging.buckets,
      position: aging.position,
      totalReceivable: aging.summary.totalReceivable,
      over90Amount: aging.summary.over90Amount,
      over90Ratio: aging.summary.over90Ratio,
      dataQualityExcludedAmount: aging.summary.dataQualityExcludedAmount,
      dataQualityExcludedInvoiceCount: aging.summary.dataQualityExcludedInvoiceCount
    },
    series
  };
}

export async function collectAnnualBusinessReportData(
  user: SessionUser,
  year: number
): Promise<BusinessReportData> {
  const annual = await getAnnualSummary(user, year);
  return {
    range: { from: new Date(annual.range.from), to: new Date(annual.range.to) },
    overview: annual.overview,
    aging: {
      buckets: annual.aging.buckets,
      totalReceivable: annual.aging.totalReceivable,
      over90Amount: annual.aging.over90Amount,
      over90Ratio: annual.aging.over90Ratio,
      dataQualityExcludedAmount: annual.aging.dataQualityExcludedAmount,
      dataQualityExcludedInvoiceCount: annual.aging.dataQualityExcludedInvoiceCount
    },
    series: annual.series,
    annual: {
      year: annual.year,
      isCurrentYear: annual.isCurrentYear,
      previousOverview: annual.previousOverview,
      yoy: annual.yoy,
      customerStats: annual.customerStats,
      contractStats: annual.contractStats
    }
  };
}
