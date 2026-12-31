import type { RangePreset } from "@/lib/shared/date-range";
import { ACTION, hasPermissionInList, RESOURCE, type Action, type Resource } from "@/lib/shared/permissions";
import { businessDateParts, businessDayEnd, businessDayStart, businessIsoDate, parseIsoDateOnly } from "@/lib/shared/business-date";
import type {
  DashboardDrilldownType,
  DashboardPeriodPreset,
  DashboardReceivableDrilldownBucket,
  DashboardSummary,
  DashboardTopCustomer,
  DashboardTrendPoint
} from "@/lib/types/dashboard";
import type { AgingBucketKey } from "@/lib/types/aging";

export type DashboardUserContext = {
  id: string;
  employeeNo: string;
  name: string;
  roleCode: string;
  permissions: { resource: Resource; actions: Action[] }[];
};

export type DashboardRangeSelection =
  | { kind: "preset"; preset: RangePreset }
  | { kind: "custom"; fromDay: string; toDay: string };

export type DrilldownTarget = {
  type: DashboardDrilldownType;
  bucket?: DashboardReceivableDrilldownBucket;
};

export const TREND_SERIES = ["新签合同", "已开票", "已回款"] as const;

export const AGING_BUCKET_LABEL: Record<AgingBucketKey, string> = {
  "0-30": "逾期 0–30 天",
  "31-60": "逾期 31–60 天",
  "61-90": "逾期 61–90 天",
  "90+": "逾期 90+ 天"
};

export const DRILLDOWN_DATE_LABEL: Record<DashboardDrilldownType, string> = {
  "contract-sign": "签订日",
  "invoice-issued": "开票日",
  "payment-received": "到账日",
  "active-contract": "到期日",
  "receivable": "到期基准日",
  "invoice-pending-review": "申请日期",
  "contract-overdue": "到期日",
  "contract-expiring": "到期日",
  "contract-uninvoiced": "生效日"
};

export const DRILLDOWN_TITLE_LABEL: Record<DashboardDrilldownType, string> = {
  "contract-sign": "新签合同明细",
  "invoice-issued": "开票净额明细",
  "payment-received": "回款到账明细",
  "active-contract": "生效中合同履约明细",
  "receivable": "应收明细",
  "invoice-pending-review": "待财务审核申请明细",
  "contract-overdue": "逾期未完结合同明细",
  "contract-expiring": "7 天内到期合同明细",
  "contract-uninvoiced": "超期未有效开票合同明细"
};

export function formatPeriodKindLabel(preset: DashboardPeriodPreset): string {
  if (preset === "month") return "月度";
  if (preset === "quarter") return "季度";
  if (preset === "year") return "年度";
  return "自定义区间";
}

const DRILLDOWN_RESOURCE: Record<DashboardDrilldownType, Resource> = {
  "contract-sign": RESOURCE.CONTRACT,
  "invoice-issued": RESOURCE.INVOICE,
  "payment-received": RESOURCE.PAYMENT,
  "active-contract": RESOURCE.CONTRACT,
  "receivable": RESOURCE.INVOICE,
  "invoice-pending-review": RESOURCE.INVOICE,
  "contract-overdue": RESOURCE.CONTRACT,
  "contract-expiring": RESOURCE.CONTRACT,
  "contract-uninvoiced": RESOURCE.CONTRACT
};

export function canReadResource(user: DashboardUserContext, resource: Resource): boolean {
  return hasPermissionInList(user.permissions, resource, ACTION.READ);
}

export function canOpenDrilldown(user: DashboardUserContext, type: DashboardDrilldownType): boolean {
  return canReadResource(user, DRILLDOWN_RESOURCE[type]) && canReadResource(user, RESOURCE.STATISTICS);
}

/** 与服务端 resolveDashboardPeriod 的 period.key 保持同一格式，用于判断屏幕数据是否滞后于选择器。 */
export function buildSummaryRequest(selection: DashboardRangeSelection): {
  key: string;
  url: string;
} {
  if (selection.kind === "preset") {
    const key = `preset:${selection.preset}`;
    return { key, url: `/api/dashboard/summary?range=${selection.preset}` };
  }
  const a = parseIsoDateOnly(selection.fromDay);
  const b = parseIsoDateOnly(selection.toDay);
  if (!a || !b || selection.fromDay > selection.toDay) {
    return buildSummaryRequest({ kind: "preset", preset: "month" });
  }
  const fromIso = businessDayStart(a.year, a.month, a.day).toISOString();
  const toIso = businessDayEnd(b.year, b.month, b.day).toISOString();
  const qs = new URLSearchParams({ from: fromIso, to: toIso });
  return { key: `custom:${fromIso}:${toIso}`, url: `/api/dashboard/summary?${qs.toString()}` };
}

/** 钻取请求参数取自屏幕当前已展示的数据区间，避免跨期加载中点到旧卡片却查新区间。 */
export function buildDrilldownUrl(
  target: DrilldownTarget,
  period: DashboardSummary["period"],
  page: number,
  pageSize: number
): string {
  const qs = new URLSearchParams({ type: target.type, page: String(page), pageSize: String(pageSize) });
  if (target.type === "receivable") qs.set("bucket", target.bucket ?? "all");
  const rangeDependent = target.type === "contract-sign" || target.type === "invoice-issued" || target.type === "payment-received";
  if (rangeDependent) {
    if (period.preset === "custom") {
      qs.set("from", period.from);
      qs.set("to", period.to);
    } else {
      qs.set("range", period.preset);
    }
  }
  return `/api/dashboard/drilldown?${qs.toString()}`;
}

export function defaultCustomDays(now: Date = new Date()): { fromDay: string; toDay: string } {
  const p = businessDateParts(now);
  return {
    fromDay: businessIsoDate(businessDayStart(p.year, p.month, 1)),
    toDay: businessIsoDate(now)
  };
}

const FULL_FORMATTER = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COMPACT_FORMATTER = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 精确金额：负号在 ¥ 前（如 -¥1,234.00），绝不出现 ¥-1,234。 */
export function formatExactMoney(value: number | null | undefined): string {
  const v = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const neg = v < 0;
  return `${neg ? "-" : ""}¥${FULL_FORMATTER.format(Math.abs(v))}`;
}

/** 大数字金额展示：恒带 ¥，≥1 万用「万」、≥1 亿用「亿」作单位，<1 万直接显示 ¥x,xxx.xx（不拼「万 元」）。 */
export function formatDashboardMoney(value: number | null | undefined): { text: string; unit: string; full: string } {
  const v = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const abs = Math.abs(v);
  const neg = v < 0;
  const scale = abs >= 100_000_000 ? 100_000_000 : abs >= 10_000 ? 10_000 : 1;
  const unit = scale === 100_000_000 ? "亿" : scale === 10_000 ? "万" : "";
  return {
    text: `${neg ? "-" : ""}¥${COMPACT_FORMATTER.format(abs / scale)}`,
    unit,
    full: formatExactMoney(v)
  };
}

export function formatPercentNumber(value: number, digits = 1): string {
  return `${(Number.isFinite(value) ? value : 0).toFixed(digits)}%`;
}

export function formatGrowthChip(growthRate: number | null, comparisonLabel: string): {
  text: string;
  direction: "up" | "down" | "flat";
} {
  if (growthRate === null || !Number.isFinite(growthRate)) {
    return { text: `${comparisonLabel} 无基数`, direction: "flat" };
  }
  if (growthRate > 0) return { text: `${comparisonLabel} +${growthRate.toFixed(2)}%`, direction: "up" };
  if (growthRate < 0) return { text: `${comparisonLabel} ${growthRate.toFixed(2)}%`, direction: "down" };
  return { text: `${comparisonLabel} 0.00%`, direction: "flat" };
}

export function formatPeriodShortLabel(period: Pick<DashboardSummary["period"], "preset" | "from" | "to">): string {
  const fromParts = businessDateParts(new Date(period.from));
  if (period.preset === "month") return `${fromParts.year}年${fromParts.month}月`;
  if (period.preset === "quarter") return `${fromParts.year}年Q${Math.floor((fromParts.month - 1) / 3) + 1}`;
  if (period.preset === "year") return `${fromParts.year}年`;
  return `${businessIsoDate(new Date(period.from))} ~ ${businessIsoDate(new Date(period.to))}`;
}

export function formatPeriodRangeText(period: Pick<DashboardSummary["period"], "from" | "to">): string {
  return `${businessIsoDate(new Date(period.from))} ~ ${businessIsoDate(new Date(period.to))}`;
}

export function formatSelectionPendingLabel(selection: DashboardRangeSelection): string {
  if (selection.kind === "preset") {
    return selection.preset === "month" ? "本月" : selection.preset === "quarter" ? "本季" : "本年";
  }
  return `${selection.fromDay} ~ ${selection.toDay}`;
}

export function isPeriodMismatch(displayedKey: string, requestedKey: string): boolean {
  return displayedKey !== requestedKey;
}

/** 轻量 SVG sparkline 的 points 字符串；空数组返回空串，恒值序列画中线。 */
export function buildSparklinePoints(values: readonly number[], width = 160, height = 28): string {
  if (values.length === 0) return "";
  if (values.length === 1) {
    return `0,${(height / 2).toFixed(2)} ${width},${(height / 2).toFixed(2)}`;
  }
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min;
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = span > 0 ? height - 3 - ((v - min) / span) * (height - 6) : height / 2;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

export function buildTrendLineData(trend: readonly DashboardTrendPoint[]): {
  label: string;
  type: (typeof TREND_SERIES)[number];
  value: number;
}[] {
  return trend.flatMap((p) => [
    { label: p.label, type: "新签合同" as const, value: p.contractAmount },
    { label: p.label, type: "已开票" as const, value: p.invoiceAmount },
    { label: p.label, type: "已回款" as const, value: p.paymentAmount }
  ]);
}

export function sharePercent(part: number, total: number): number {
  return total > 0 ? (part / total) * 100 : 0;
}

export function buildTopCustomerBarRows(rows: readonly DashboardTopCustomer[], metric: "contract" | "payment") {
  const valueOf = (r: DashboardTopCustomer) => (metric === "contract" ? r.contractAmount : r.paymentAmount);
  const max = rows.reduce((m, r) => Math.max(m, valueOf(r)), 0);
  return rows.map((r, index) => ({
    row: r,
    rank: index + 1,
    value: valueOf(r),
    widthPercent: max > 0 ? Math.max(2, (valueOf(r) / max) * 100) : 0
  }));
}

export function isPresetPeriod(preset: DashboardPeriodPreset): preset is RangePreset {
  return preset === "month" || preset === "quarter" || preset === "year";
}
