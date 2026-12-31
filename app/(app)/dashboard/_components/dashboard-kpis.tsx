"use client";

import type { ReactNode } from "react";
import { Button, Card, Tooltip, theme } from "antd";
import {
  AccountBookOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  AuditOutlined,
  FileTextOutlined,
  InfoCircleOutlined,
  MinusOutlined,
  MoneyCollectOutlined,
  RightOutlined
} from "@ant-design/icons";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { DashboardSummary } from "@/lib/types/dashboard";
import {
  buildSparklinePoints,
  canOpenDrilldown,
  formatDashboardMoney,
  formatGrowthChip,
  formatPercentNumber,
  sharePercent,
  type DashboardUserContext,
  type DrilldownTarget
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

type Props = {
  data: DashboardSummary;
  user: DashboardUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};

function Sparkline({ values, color }: { values: number[]; color: string }) {
  return (
    <svg viewBox="0 0 160 28" className={styles.kpiSpark} preserveAspectRatio="none" aria-hidden="true">
      <polyline
        points={buildSparklinePoints(values, 160, 28)}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function GrowthChip({ rate, label }: { rate: number | null; label: string }) {
  const chip = formatGrowthChip(rate, label);
  const icon = chip.direction === "up"
    ? <ArrowUpOutlined style={{ fontSize: 10 }} />
    : chip.direction === "down"
      ? <ArrowDownOutlined style={{ fontSize: 10 }} />
      : <MinusOutlined style={{ fontSize: 10 }} />;
  const toneClass = chip.direction === "up" ? styles.toneUp : chip.direction === "down" ? styles.toneDown : styles.toneFlat;
  return (
    <span className={`${styles.growthChip} ${toneClass}`}>
      {icon}
      <span>{chip.text}</span>
    </span>
  );
}

type KpiCardProps = {
  testId: string;
  label: string;
  icon: ReactNode;
  iconColor: string;
  tooltip: ReactNode;
  value: string;
  unit?: string;
  fullValue: string;
  footLeft: ReactNode;
  growth?: { rate: number | null; label: string };
  spark?: ReactNode;
  clickable: boolean;
  onOpen: () => void;
};

function KpiCard(props: KpiCardProps) {
  const { testId, label, icon, iconColor, tooltip, value, unit, fullValue, footLeft, growth, spark, clickable, onOpen } = props;
  const { isMobile } = useResponsive();
  return (
    <Card
      size="small"
      hoverable={clickable}
      className={`${styles.kpiCard} ${clickable ? styles.kpiInteractive : ""}`}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid={testId}
      onClick={clickable ? onOpen : undefined}
    >
      <div className={styles.kpiHeader}>
        <div className={styles.kpiLabel}>
          <span className={styles.kpiIcon} style={{ color: iconColor }}>{icon}</span>
          <span>{label}</span>
          <Tooltip title={tooltip} placement="top">
            <InfoCircleOutlined aria-label={`${label}口径说明`} style={{ fontSize: 12, color: "var(--dash-muted)" }} />
          </Tooltip>
        </div>
        {clickable ? (
          isMobile ? (
            <Button
              type="text"
              size="small"
              icon={<RightOutlined style={{ fontSize: 11 }} />}
              aria-label={`${label}明细`}
              style={{ padding: 0, width: 22, minWidth: 22, height: 22, flexShrink: 0 }}
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
            />
          ) : (
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: "auto", fontSize: 12 }}
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
            >
              明细
            </Button>
          )
        ) : null}
      </div>
      <Tooltip title={fullValue} placement="bottomLeft">
        <div className={styles.kpiValueRow}>
          <span className={styles.kpiValue} data-testid={`${testId}-value`}>{value}</span>
          {unit ? <span className={styles.kpiUnit}>{unit}</span> : null}
        </div>
      </Tooltip>
      {spark}
      <div className={styles.kpiFoot}>
        <span>{footLeft}</span>
        {growth ? <GrowthChip rate={growth.rate} label={growth.label} /> : null}
      </div>
    </Card>
  );
}

export function DashboardKpis({ data, user, onOpenDrilldown }: Props) {
  const { token } = theme.useToken();
  const { flow, receivables: r, period } = data;
  const comparisonLabel = period.comparisonLabel;
  const c = formatDashboardMoney(flow.contract.amount);
  const inv = formatDashboardMoney(flow.invoice.amount);
  const pay = formatDashboardMoney(flow.payment.amount);
  const ar = formatDashboardMoney(r.totalOpenAmount);
  const overdueShare = sharePercent(r.overdueAmount, r.totalOpenAmount);
  const notDueShare = sharePercent(r.notDueAmount, r.totalOpenAmount);
  const dqShare = Math.max(0, 100 - overdueShare - notDueShare);
  return (
    <section className={styles.kpiGrid} aria-label="核心经营指标">
      <KpiCard
        testId="kpi-contract"
        label="新签合同额"
        icon={<FileTextOutlined />}
        iconColor={token.colorPrimary}
        tooltip="区间内签订的有效合同（生效中/已完结，排除草稿与迁移零元占位）总额，含税口径。点击卡片查看逐份合同明细。"
        value={c.text}
        unit={c.unit}
        fullValue={c.full}
        footLeft={`${flow.contract.count} 份有效合同`}
        growth={{ rate: flow.contract.growthRate, label: comparisonLabel }}
        spark={<Sparkline values={data.trend.map((t) => t.contractAmount)} color={token.colorPrimary} />}
        clickable={canOpenDrilldown(user, "contract-sign")}
        onOpen={() => onOpenDrilldown({ type: "contract-sign" })}
      />
      <KpiCard
        testId="kpi-invoice"
        label="已开票净额"
        icon={<AuditOutlined />}
        iconColor={token.colorWarningActive}
        tooltip="实际开票日落在区间内的已开票净额（红冲原票 +A 与负数红冲票 −A 相互抵减），不与区间新签额直接相除充当合同开票进度。"
        value={inv.text}
        unit={inv.unit}
        fullValue={inv.full}
        footLeft={`${flow.invoice.count} 条记录${flow.invoice.negativeCount > 0 ? `（含红冲 ${flow.invoice.negativeCount}）` : ""}`}
        growth={{ rate: flow.invoice.growthRate, label: comparisonLabel }}
        spark={<Sparkline values={data.trend.map((t) => t.invoiceAmount)} color={token.colorWarningActive} />}
        clickable={canOpenDrilldown(user, "invoice-issued")}
        onOpen={() => onOpenDrilldown({ type: "invoice-issued" })}
      />
      <KpiCard
        testId="kpi-payment"
        label="已回款额"
        icon={<MoneyCollectOutlined />}
        iconColor={token.colorSuccessActive}
        tooltip="到账日期落在区间内、状态为已确认/已对账的回款合计。包含收到历史发票回款的金额，不与区间开票额简单相减充当应收余额。"
        value={pay.text}
        unit={pay.unit}
        fullValue={pay.full}
        footLeft={`${flow.payment.count} 笔确认/对账`}
        growth={{ rate: flow.payment.growthRate, label: comparisonLabel }}
        spark={<Sparkline values={data.trend.map((t) => t.paymentAmount)} color={token.colorSuccessActive} />}
        clickable={canOpenDrilldown(user, "payment-received")}
        onOpen={() => onOpenDrilldown({ type: "payment-received" })}
      />
      <KpiCard
        testId="kpi-receivable"
        label="当前未收发票余额"
        icon={<AccountBookOutlined />}
        iconColor={token.colorError}
        tooltip="截至当前时刻全部已开票未核销余额（单票 > ¥0.01）= 逾期 + 未到期 + 异常隔离。不含未挂发票预收款；不随区间变化。点击查看构成。"
        value={ar.text}
        unit={ar.unit}
        fullValue={ar.full}
        footLeft={`时点 · 逾期占未收 ${formatPercentNumber(r.overdueRatio)}`}
        spark={(
          <div style={{ marginTop: 8, height: 28, display: "flex", alignItems: "center" }}>
            <div className={styles.compositionBar} style={{ margin: 0, width: "100%" }}>
              {r.overdueAmount > 0 ? <div className={styles.compositionSeg} style={{ width: `${overdueShare}%`, background: token.colorError }} /> : null}
              {r.notDueAmount > 0 ? <div className={styles.compositionSeg} style={{ width: `${notDueShare}%`, background: token.colorPrimary }} /> : null}
              {r.dataQualityExcludedAmount > 0 ? <div className={styles.compositionSeg} style={{ width: `${dqShare}%`, background: token.colorWarningActive }} /> : null}
            </div>
          </div>
        )}
        clickable={canOpenDrilldown(user, "receivable")}
        onOpen={() => onOpenDrilldown({ type: "receivable", bucket: "all" })}
      />
    </section>
  );
}
