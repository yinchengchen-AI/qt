"use client";
import Link from "next/link";
import { Card, theme } from "antd";
import { AGING_BUCKET_KEYS, type AgingBucketKey } from "@/lib/types/aging";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import { AGING_BUCKET_LABEL, canOpenDrilldown, formatExactMoney, formatPercentNumber, sharePercent, type DrilldownTarget, type OverviewUserContext } from "./overview-view-model";
import styles from "./overview.module.css";
const BUCKET_COLOR: Record<AgingBucketKey, string> = {
  "0-30": "#faad14",
  "31-60": "#fa8c16",
  "61-90": "#f5222d",
  "90+": "#cf1322"
};
export function OverviewReceivableStrip({
  data,
  user,
  onOpenDrilldown
}: {
  data: StatsOverviewData;
  user: OverviewUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
}) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const r = data.receivables;
  const clickable = canOpenDrilldown(user, "receivable");
  return (
    <Card
      size="small"
      className={styles.panel}
      title={(
        <div>
          <div>逾期账龄结构（时点）</div>
          <div className={styles.sectionSub}>逾期合计 {formatExactMoney(r.overdueAmount)}（{r.overdueInvoiceCount} 张） · 未到期 {formatExactMoney(r.notDueAmount)} 已单列，不计入四桶</div>
        </div>
      )}
      extra={<Link href="/statistics/aging" style={{ fontSize: 12 }}>进入账龄分析</Link>}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="overview-aging-panel"
    >
      <div className={styles.receivableGrid}>
        {AGING_BUCKET_KEYS.map((k) => {
          const value = r.buckets[k];
          const share = sharePercent(value, r.overdueAmount);
          const inner = (
            <>
              <div className={styles.cellLabel}>{AGING_BUCKET_LABEL[k]}</div>
              <div className={styles.cellValue} style={{ color: token.colorText }}>{formatExactMoney(value)}</div>
              <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 8 }}>
                <div className={styles.track}><div className={styles.fill} style={{ width: `${share}%`, background: BUCKET_COLOR[k] }} /></div>
                <span className={styles.barMeta}>{formatPercentNumber(share)}</span>
              </div>
            </>
          );
          return clickable ? (
            <button
              key={k}
              type="button"
              className={`${styles.receivableCell} ${styles.receivableCellClickable}`}
              data-testid={`ov-bucket-${k}`}
              data-amount={value}
              onClick={() => onOpenDrilldown({ type: "receivable", bucket: k })}
            >
              {inner}
            </button>
          ) : (
            <div key={k} className={styles.receivableCell} data-testid={`ov-bucket-${k}`}>
              {inner}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
