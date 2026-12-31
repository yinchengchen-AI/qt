"use client";
import { useState } from "react";
import Link from "next/link";
import { Card, Segmented, Tag, Tooltip, theme } from "antd";
import { CheckCircleOutlined, RightOutlined } from "@ant-design/icons";
import { EmptyState } from "@/components/ui/empty-state";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import {
  METRIC_DRILLDOWN_TYPE,
  METRIC_LABEL,
  buildCustomerBarModel,
  buildRegionBarModel,
  canOpenDrilldown,
  formatDashboardMoney,
  formatExactMoney,
  sharePercent,
  type BreakdownMetric,
  type DrilldownTarget,
  type OverviewUserContext
} from "./overview-view-model";
import styles from "./overview.module.css";
type Props = {
  data: StatsOverviewData;
  user: OverviewUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};
export function OverviewBreakdown({ data, user, onOpenDrilldown }: Props) {
  const [dim, setDim] = useState<"region" | "customer">("region");
  const [metric, setMetric] = useState<BreakdownMetric>("contract");
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const model = dim === "region"
    ? buildRegionBarModel(data.breakdown.regions, metric, 8)
    : buildCustomerBarModel(data.breakdown.customerRankings[metric], metric);
  const sumCents = model.rows.reduce((s, r) => s + Math.round(r.value * 100), 0);
  const totalCents = Math.round(model.total * 100);
  const reconciled = sumCents === totalCents;
  const drillType = METRIC_DRILLDOWN_TYPE[metric];
  const clickableAllowed = canOpenDrilldown(user, drillType);
  const barColor = metric === "contract" ? token.colorPrimary : metric === "invoice" ? token.colorWarningActive : token.colorSuccess;
  return (
    <Card
      size="small"
      className={styles.panel}
      title={(
        <div>
          <div>多维经营贡献</div>
          <div className={styles.sectionSub}>当前区间 · 前 N 项与「其余」合并行相加等于总盘</div>
        </div>
      )}
      extra={<Link href="/statistics/performance" style={{ fontSize: 12 }}>团队业绩排行</Link>}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="breakdown-panel"
      data-dim={dim}
      data-metric={metric}
    >
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
        <Segmented<"region" | "customer">
          size="small"
          value={dim}
          onChange={setDim}
          options={[{ value: "region", label: "按区域" }, { value: "customer", label: "按客户" }]}
        />
        <Segmented<BreakdownMetric>
          size="small"
          value={metric}
          onChange={setMetric}
          options={[
            { value: "contract", label: "合同额" },
            { value: "invoice", label: "开票额" },
            { value: "payment", label: "回款额" }
          ]}
        />
      </div>
      {model.rows.length === 0 || model.rows.every((r) => r.value === 0) ? (
        <EmptyState empty height={250} title={`本区间暂无${METRIC_LABEL[metric]}贡献记录`} description="切换指标或区间查看其他维度数据" />
      ) : (
        <div className={styles.barList}>
          {model.rows.map((row, index) => {
            let target: DrilldownTarget | null = null;
            if (!row.isOther && clickableAllowed) {
              if (dim === "region" && "region" in row && row.region) {
                target = { type: drillType, district: row.region.district, town: row.region.town };
              } else if ("customerId" in row && row.customerId) {
                target = { type: drillType, customerId: row.customerId };
              }
            }
            const m = formatDashboardMoney(row.value);
            const inner = (
              <>
                <div className={styles.barTop}>
                  <div className={styles.barLeft}>
                    {!row.isOther ? <span className={`${styles.rankBadge} ${index < 3 ? styles.rankBadgeTop : ""}`}>{index + 1}</span> : <span className={styles.rankBadge}>…</span>}
                    <span className={styles.barLabel} title={row.label}>{row.label}</span>
                    {target ? <RightOutlined style={{ fontSize: 10, color: "var(--ov-muted)", flexShrink: 0 }} /> : null}
                  </div>
                  <Tooltip title={formatExactMoney(row.value)}>
                    <span className={styles.barValue}>{m.text}{m.unit}</span>
                  </Tooltip>
                </div>
                <div className={styles.barBottom}>
                  <div className={styles.track}>
                    <div className={styles.fill} style={{ width: `${row.widthPercent}%`, background: row.isOther ? token.colorTextQuaternary : barColor, opacity: row.isOther ? 0.6 : 1 }} />
                  </div>
                  <span className={styles.barMeta}>占比 {formatShareText(row.value, model.total)}</span>
                </div>
              </>
            );
            return target ? (
              <button
                key={row.key}
                type="button"
                className={`${styles.barRow} ${styles.barRowClickable}`}
                data-testid="breakdown-row"
                data-value={row.value}
                onClick={() => { if (target) onOpenDrilldown(target); }}
              >
                {inner}
              </button>
            ) : (
              <div key={row.key} className={styles.barRow} data-testid="breakdown-row-static" data-value={row.value}>
                {inner}
              </div>
            );
          })}
        </div>
      )}
      <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <span className={styles.sectionSub}>{METRIC_LABEL[metric]}显示合计 {formatExactMoney(model.total)}</span>
        <Tag color={reconciled ? "success" : "error"} icon={reconciled ? <CheckCircleOutlined /> : undefined}>
          {reconciled ? "合计对账一致" : "合计校验异常"}
        </Tag>
      </div>
    </Card>
  );
}
function formatShareText(value: number, total: number): string {
  if (total === 0) return "0.0%";
  const pct = sharePercent(value, total);
  return `${pct.toFixed(1)}%`;
}
