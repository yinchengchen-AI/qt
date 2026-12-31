"use client";

import Link from "next/link";
import { Card, Tooltip, theme } from "antd";
import { InfoCircleOutlined } from "@ant-design/icons";
import { AGING_BUCKET_KEYS, type AgingBucketKey } from "@/lib/types/aging";
import { RESOURCE } from "@/lib/shared/permissions";
import type { DashboardReceivableDrilldownBucket, DashboardSummary } from "@/lib/types/dashboard";
import { useResponsive } from "@/lib/client/use-breakpoint";
import {
  AGING_BUCKET_LABEL,
  canOpenDrilldown,
  canReadResource,
  formatExactMoney,
  formatPercentNumber,
  sharePercent,
  type DashboardUserContext,
  type DrilldownTarget
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

const BUCKET_FILL: Record<AgingBucketKey, string> = {
  "0-30": "#faad14",
  "31-60": "#fa8c16",
  "61-90": "#f5222d",
  "90+": "#cf1322"
};

type Props = {
  data: DashboardSummary;
  user: DashboardUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};

export function DashboardReceivables({ data, user, onOpenDrilldown }: Props) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const r = data.receivables;
  const clickable = canOpenDrilldown(user, "receivable");
  const canOpenAging = canReadResource(user, RESOURCE.STATISTICS);
  const total = r.totalOpenAmount;
  const overdueShare = sharePercent(r.overdueAmount, total);
  const notDueShare = sharePercent(r.notDueAmount, total);
  const dqShare = sharePercent(r.dataQualityExcludedAmount, total);

  const renderSubNote = (
    testId: string,
    label: string,
    count: number,
    amount: number,
    bucket: DashboardReceivableDrilldownBucket,
    color?: string
  ) => {
    const inner = (
      <>
        <span>{label}（{count} 张）</span>
        <strong style={{ color: color ?? "var(--dash-text)", fontVariantNumeric: "tabular-nums" }}>{formatExactMoney(amount)}</strong>
      </>
    );
    return clickable ? (
      <button
        type="button"
        className={styles.subNoteRow}
        data-testid={testId}
        onClick={() => onOpenDrilldown({ type: "receivable", bucket })}
      >
        {inner}
      </button>
    ) : (
      <div className={styles.subNoteRow} style={{ cursor: "default" }} data-testid={testId}>
        {inner}
      </div>
    );
  };

  return (
    <Card
      size="small"
      className={styles.panel}
      title={(
        <div>
          <div>应收与逾期结构</div>
          <div className={styles.sectionSub}>时点存量 · 按到期日计龄（空回退开票日）</div>
        </div>
      )}
      extra={canOpenAging ? <Link href="/statistics/aging" style={{ fontSize: 12 }}>账龄分析</Link> : null}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="receivable-panel"
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, color: "var(--dash-muted)" }}>未收发票余额（含异常隔离）</span>
        <strong style={{ fontSize: 20, fontWeight: 650, fontVariantNumeric: "tabular-nums" }} data-testid="receivable-total-amount">
          {formatExactMoney(total)}
        </strong>
      </div>
      <div className={styles.compositionBar}>
        {r.overdueAmount > 0 ? <div className={styles.compositionSeg} style={{ width: `${overdueShare}%`, background: token.colorError }} /> : null}
        {r.notDueAmount > 0 ? <div className={styles.compositionSeg} style={{ width: `${notDueShare}%`, background: token.colorPrimary }} /> : null}
        {r.dataQualityExcludedAmount > 0 ? <div className={styles.compositionSeg} style={{ width: `${dqShare}%`, background: token.colorWarningActive }} /> : null}
      </div>
      <div className={styles.legendList}>
        <Tooltip title="逾期应收 ÷ 全部未收发票余额（含未到期与异常隔离）">
          <span>
            <i className={styles.legendDot} style={{ background: token.colorError }} />
            逾期 {formatPercentNumber(sharePercent(r.overdueAmount, total))}
          </span>
        </Tooltip>
        <span>
          <i className={styles.legendDot} style={{ background: token.colorPrimary }} />
          未到期 {formatPercentNumber(sharePercent(r.notDueAmount, total))}
        </span>
        {r.dataQualityExcludedAmount > 0 ? (
          <span>
            <i className={styles.legendDot} style={{ background: token.colorWarningActive }} />
            异常隔离 {formatPercentNumber(sharePercent(r.dataQualityExcludedAmount, total))}
          </span>
        ) : null}
        <span style={{ marginLeft: "auto" }}>共 {r.totalOpenCount} 张</span>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 6, fontSize: 12, color: "var(--dash-muted)" }}>
        <span>逾期四桶明细（占比按逾期应收计算）</span>
        <InfoCircleOutlined aria-label="逾期四桶口径说明" style={{ fontSize: 11 }} />
      </div>
      <div className={styles.meterList}>
        {AGING_BUCKET_KEYS.map((k) => {
          const amount = r.buckets[k];
          const pct = sharePercent(amount, r.overdueAmount);
          const inner = (
            <>
              <div className={styles.meterTop}>
                <span>
                  <i className={styles.legendDot} style={{ background: BUCKET_FILL[k] }} />
                  {AGING_BUCKET_LABEL[k]}
                </span>
                <strong style={{ fontVariantNumeric: "tabular-nums" }}>{formatExactMoney(amount)}</strong>
              </div>
              <div className={styles.meterBottom}>
                <div className={styles.track}>
                  <div className={styles.fill} style={{ width: `${pct}%`, background: BUCKET_FILL[k] }} />
                </div>
                <span className={styles.meterMeta}>{formatPercentNumber(pct)}</span>
              </div>
            </>
          );
          return clickable ? (
            <button
              key={k}
              type="button"
              className={styles.meterRow}
              data-testid={`receivable-bucket-${k}`}
              data-amount={amount}
              onClick={() => onOpenDrilldown({ type: "receivable", bucket: k })}
            >
              {inner}
            </button>
          ) : (
            <div key={k} className={styles.meterRow} style={{ cursor: "default" }} data-testid={`receivable-bucket-${k}`} data-amount={amount}>
              {inner}
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 8, borderTop: "1px solid var(--dash-border)", paddingTop: 4 }}>
        {renderSubNote("receivable-not-due", "未到期已开票未收", r.notDueInvoiceCount, r.notDueAmount, "not-due", token.colorPrimary)}
        {r.dataQualityExcludedInvoiceCount > 0
          ? renderSubNote("receivable-dq", "异常账龄隔离（不计入逾期）", r.dataQualityExcludedInvoiceCount, r.dataQualityExcludedAmount, "dq", token.colorWarningActive)
          : null}
      </div>
    </Card>
  );
}
