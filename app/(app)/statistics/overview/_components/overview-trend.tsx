"use client";
import dynamic from "next/dynamic";
import { Card, Skeleton, Tag, theme } from "antd";
import { EmptyState } from "@/components/ui/empty-state";
import { businessIsoDate } from "@/lib/shared/business-date";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import { OVERVIEW_TREND_SERIES, buildOverviewTrendData, formatExactMoney, formatPeriodRangeText } from "./overview-view-model";
import styles from "./overview.module.css";
const Line = dynamic(() => import("@ant-design/charts").then((m) => m.Line), {
  ssr: false,
  loading: () => <Skeleton active title={false} paragraph={{ rows: 6 }} />
});
function formatAxisMoney(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 100_000_000) return `${Number((value / 100_000_000).toFixed(2))}亿`;
  if (abs >= 10_000) return `${Number((value / 10_000).toFixed(1))}万`;
  return Math.round(value).toLocaleString("zh-CN");
}
export function OverviewTrend({ data, chartHeight }: { data: StatsOverviewData; chartHeight: number }) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const lineData = buildOverviewTrendData(data.trend);
  const hasFlow = data.flow.contract.count + data.flow.invoice.count + data.flow.payment.count > 0;
  const rangeByLabel = Object.fromEntries(
    data.trend.map((t) => [t.label, `${businessIsoDate(new Date(t.start))} ~ ${businessIsoDate(new Date(t.end))}`])
  );
  const colors = [token.colorPrimary, token.colorWarningActive, token.colorSuccessActive];
  return (
    <Card
      size="small"
      className={styles.panel}
      title={(
        <div>
          <div>区间经营趋势</div>
          <div className={styles.sectionSub}>{data.granularityLabel} · {formatPeriodRangeText(data.period)} · 合计与上方 KPI 一致</div>
        </div>
      )}
      extra={<Tag color="blue">区间指标</Tag>}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="overview-trend-panel"
    >
      <div className={styles.trendBox} style={{ height: chartHeight }}>
        {!hasFlow ? (
          <EmptyState empty height={chartHeight} title="本区间暂无合同、开票或回款记录" description="可切换其他预设或自定义区间查看" />
        ) : (
          <Line
            data={lineData}
            xField="label"
            yField="value"
            colorField="type"
            height={chartHeight}
            autoFit
            smooth={false}
            scale={{ color: { domain: [...OVERVIEW_TREND_SERIES], range: colors } }}
            legend={{ color: { position: "top" } }}
            axis={{
              x: {
                labelFontSize: isMobile ? 10 : 11,
                labelOverlap: [{ type: "rotate" }, { type: "hide", keepHeader: true, keepTail: true }]
              },
              y: {
                labelFormatter: (v: unknown) => formatAxisMoney(Number(v)),
                labelFontSize: isMobile ? 10 : 11,
                labelFill: token.colorTextSecondary
              }
            }}
            tooltip={{
              title: (d: Record<string, unknown>) => rangeByLabel[String(d.label)] ?? String(d.label),
              items: [(d: Record<string, unknown>) => ({ name: String(d.type), value: formatExactMoney(Number(d.value)) })]
            }}
            {...(data.trend.length <= 16 ? { point: { size: 3 } } : {})}
          />
        )}
      </div>
    </Card>
  );
}
