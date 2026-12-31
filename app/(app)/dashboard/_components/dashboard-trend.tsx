"use client";

import dynamic from "next/dynamic";
import { Card, Skeleton, Tag, theme } from "antd";
import { EmptyState } from "@/components/ui/empty-state";
import { businessIsoDate } from "@/lib/shared/business-date";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { DashboardSummary } from "@/lib/types/dashboard";
import { TREND_SERIES, buildTrendLineData, formatExactMoney } from "./dashboard-view-model";
import styles from "./dashboard.module.css";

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

type Props = {
  data: DashboardSummary;
  chartHeight: number;
};

export function DashboardTrend({ data, chartHeight }: Props) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const lineData = buildTrendLineData(data.trend);
  const hasAnyFlow = data.flow.contract.count + data.flow.invoice.count + data.flow.payment.count > 0;
  const rangeLabelByBucket = Object.fromEntries(
    data.trend.map((t) => [t.label, `${businessIsoDate(new Date(t.start))} ~ ${businessIsoDate(new Date(t.end))}`])
  );
  const granularityLabel = data.trendGranularity === "day" ? "按日统计" : data.trendGranularity === "week" ? "每 7 天分段统计" : "按月统计";
  const colors = [token.colorPrimary, token.colorWarningActive, token.colorSuccessActive];

  return (
    <Card
      size="small"
      className={`${styles.panel} ${styles.trendPanel}`}
      title={(
        <div>
          <div>合同 / 开票 / 回款趋势</div>
          <div className={styles.sectionSub}>{granularityLabel} · 汇总与上方区间流量 KPI 完全一致</div>
        </div>
      )}
      extra={<Tag color="blue">区间指标</Tag>}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="dashboard-trend-panel"
    >
      <div className={styles.trendBox} style={{ height: chartHeight }}>
        {!hasAnyFlow ? (
          <EmptyState
            empty
            height={chartHeight}
            title="本区间暂无合同、开票或回款记录"
            description="可切换季度、年度或自定义区间查看"
          />
        ) : (
          <Line
            data={lineData}
            xField="label"
            yField="value"
            colorField="type"
            height={chartHeight}
            autoFit
            smooth={false}
            scale={{ color: { domain: [...TREND_SERIES], range: colors } }}
            legend={{ color: { position: "top" } }}
            axis={{
              x: {
                labelFontSize: isMobile ? 10 : 11,
                labelOverlap: [
                  { type: "rotate" },
                  { type: "hide", keepHeader: true, keepTail: true }
                ]
              },
              y: {
                labelFormatter: (v: unknown) => formatAxisMoney(Number(v)),
                labelFontSize: isMobile ? 10 : 11,
                labelFill: token.colorTextSecondary
              }
            }}
            tooltip={{
              title: (d: Record<string, unknown>) => rangeLabelByBucket[String(d.label)] ?? String(d.label),
              items: [
                (d: Record<string, unknown>) => ({ name: String(d.type), value: formatExactMoney(Number(d.value)) })
              ]
            }}
            {...(data.trend.length <= 16 ? { point: { size: 3 } } : {})}
          />
        )}
      </div>
    </Card>
  );
}
