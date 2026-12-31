"use client";

import { Card, Progress, Tag, theme } from "antd";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { DashboardSummary } from "@/lib/types/dashboard";
import {
  canOpenDrilldown,
  formatExactMoney,
  formatPercentNumber,
  type DashboardUserContext,
  type DrilldownTarget
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

type Props = {
  data: DashboardSummary;
  user: DashboardUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};

export function DashboardFulfillment({ data, user, onOpenDrilldown }: Props) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const f = data.fulfillment;
  const clickable = canOpenDrilldown(user, "active-contract");
  const renderBlock = (
    title: string,
    percent: number,
    detailLabel: string,
    amount: number,
    strokeColor: string,
    testId: string
  ) => {
    const inner = (
      <>
        <div className={styles.progressHead}>
          <span style={{ fontSize: 13, color: "var(--dash-muted)" }}>{title}</span>
          <span className={styles.progressBig}>{formatPercentNumber(percent)}</span>
        </div>
        <Progress
          percent={Math.min(100, Math.max(0, percent))}
          showInfo={false}
          strokeColor={strokeColor}
          size={{ height: 8 }}
        />
        <div style={{ marginTop: 6, fontSize: 12, color: "var(--dash-muted)" }}>
          {detailLabel} {formatExactMoney(amount)}
        </div>
      </>
    );
    return clickable ? (
      <button type="button" className={styles.progressBlock} data-testid={testId} onClick={() => onOpenDrilldown({ type: "active-contract" })}>
        {inner}
      </button>
    ) : (
      <div className={styles.progressBlock} style={{ cursor: "default" }} data-testid={testId}>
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
          <div>生效合同履约</div>
          <div className={styles.sectionSub}>累计履约进度 · 不受上方区间影响</div>
        </div>
      )}
      extra={<Tag>时点</Tag>}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="fulfillment-panel"
      data-contract-amount={f.activeContractAmount}
    >
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={{ fontSize: 13, color: "var(--dash-muted)" }}>{f.activeContractCount} 份生效中合同</span>
        <strong style={{ fontSize: 16, fontVariantNumeric: "tabular-nums" }}>{formatExactMoney(f.activeContractAmount)}</strong>
      </div>
      <div className={styles.progressStack}>
        {renderBlock("累计开票进度", f.invoiceProgress, "累计已开票净额", f.invoicedAmount, token.colorPrimary, "fulfillment-invoice")}
        {renderBlock("累计回款进度", f.paymentProgress, "累计已回款（含预收）", f.paidAmount, token.colorSuccess, "fulfillment-payment")}
      </div>
      <div className={styles.footnote}>
        分子为上述生效中合同自签订以来的累计值；回款按合同汇总（含未挂票预收款），因此不等于区间回款也不直接等于发票未收余额。点击进度查看逐份合同。
      </div>
    </Card>
  );
}
