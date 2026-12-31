"use client";
import { Card, Progress, Tag, theme } from "antd";
import { ArrowDownOutlined, RightOutlined } from "@ant-design/icons";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import { canOpenDrilldown, formatExactMoney, formatPercentNumber, type DrilldownTarget, type OverviewUserContext } from "./overview-view-model";
import styles from "./overview.module.css";
type Props = {
  data: StatsOverviewData;
  user: OverviewUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};
export function OverviewConversion({ data, user, onOpenDrilldown }: Props) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const c = data.conversion;
  const firstClickable = canOpenDrilldown(user, "contract-sign");
  const stepBody = (label: string, amount: number, sub: string) => (
    <>
      <div className={styles.funnelHead}><span>{label}</span><span>{sub}</span></div>
      <div className={styles.funnelAmount}>{formatExactMoney(amount)}</div>
    </>
  );
  return (
    <Card
      size="small"
      className={styles.panel}
      title={(
        <div>
          <div>新签合同同群转化</div>
          <div className={styles.sectionSub}>只追踪本区间新签的这一批合同</div>
        </div>
      )}
      extra={<Tag color="geekblue">同群口径</Tag>}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="conversion-panel"
      data-contract-amount={c.contractAmount}
    >
      <div className={styles.funnelStack}>
        {firstClickable ? (
          <button type="button" className={`${styles.funnelStep} ${styles.funnelStepClickable}`} onClick={() => onOpenDrilldown({ type: "contract-sign" })}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>{stepBody("第 1 步 · 区间新签合同", c.contractAmount, `${c.contractCount} 份`)}</div>
              <RightOutlined aria-hidden="true" style={{ color: token.colorTextTertiary, fontSize: 12, marginTop: 18 }} />
            </div>
          </button>
        ) : (
          <div className={styles.funnelStep}>{stepBody("第 1 步 · 区间新签合同", c.contractAmount, `${c.contractCount} 份`)}</div>
        )}
        <div className={styles.connector}>
          <ArrowDownOutlined style={{ color: token.colorPrimary }} />
          <span>开票覆盖率 <strong style={{ color: "var(--ov-text)" }}>{c.invoiceCoverageRate !== null ? formatPercentNumber(c.invoiceCoverageRate) : "—"}</strong></span>
        </div>
        <div className={styles.funnelStep}>
          {stepBody("第 2 步 · 这批合同累计已开票", c.invoicedAmount, "含红冲净额")}
          <Progress percent={Math.min(100, Math.max(0, c.invoiceCoverageRate ?? 0))} showInfo={false} size={{ height: 6 }} strokeColor={token.colorPrimary} style={{ marginTop: 6, marginBottom: 0 }} />
        </div>
        <div className={styles.connector}>
          <ArrowDownOutlined style={{ color: token.colorSuccessActive }} />
          <span>回款达成率 <strong style={{ color: "var(--ov-text)" }}>{c.paymentAchievementRate !== null ? formatPercentNumber(c.paymentAchievementRate) : "—"}</strong></span>
        </div>
        <div className={styles.funnelStep}>
          {stepBody("第 3 步 · 这批合同累计已回款", c.paidAmount, "含合同预收款")}
          <Progress percent={Math.min(100, Math.max(0, c.paymentAchievementRate ?? 0))} showInfo={false} size={{ height: 6 }} strokeColor={token.colorSuccess} style={{ marginTop: 6, marginBottom: 0 }} />
        </div>
      </div>
      <div className={styles.sectionSub} style={{ marginTop: 10 }}>
        已开票部分的回款占比 {c.invoicedPaymentRatio !== null ? formatPercentNumber(c.invoicedPaymentRatio) : "—"}；累计值截至区间末按当前状态回算。第 2/3 步是累计值，不与区间开票/回款流量混同。
      </div>
    </Card>
  );
}
