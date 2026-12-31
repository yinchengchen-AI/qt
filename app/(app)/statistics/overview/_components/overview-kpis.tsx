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
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import {
  buildSparklinePoints,
  canOpenDrilldown,
  formatDashboardMoney,
  formatGrowthChip,
  formatPercentNumber,
  sharePercent,
  type DrilldownTarget,
  type OverviewUserContext
} from "./overview-view-model";
import styles from "./overview.module.css";
type Props = {
  data: StatsOverviewData;
  user: OverviewUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};
function Sparkline({ values, color }: { values: number[]; color: string }) {
  return (
    <svg viewBox="0 0 160 28" style={{ marginTop: 8, width: "100%", height: 28, display: "block" }} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={buildSparklinePoints(values, 160, 28)} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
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
  const cls = chip.direction === "up" ? styles.toneUp : chip.direction === "down" ? styles.toneDown : styles.toneFlat;
  return <span className={`${styles.growthChip} ${cls}`}>{icon}<span>{chip.text}</span></span>;
}
type KpiProps = {
  testId: string;
  label: string;
  icon: ReactNode;
  iconColor: string;
  tooltip: string;
  value: string;
  unit?: string;
  fullValue: string;
  footLeft: ReactNode;
  growth?: { rate: number | null; label: string };
  extraVisual?: ReactNode;
  spark?: ReactNode;
  clickable: boolean;
  onOpen: () => void;
};
function KpiCard(p: KpiProps) {
  const { isMobile } = useResponsive();
  return (
    <Card
      size="small"
      hoverable={p.clickable}
      className={`${styles.kpiCard} ${p.clickable ? styles.kpiInteractive : ""}`}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid={p.testId}
      onClick={p.clickable ? p.onOpen : undefined}
    >
      <div className={styles.kpiHeader}>
        <div className={styles.kpiLabel}>
          <span className={styles.kpiIcon} style={{ color: p.iconColor }}>{p.icon}</span>
          <span>{p.label}</span>
          <Tooltip title={p.tooltip}>
            <InfoCircleOutlined aria-label={`${p.label}口径说明`} style={{ fontSize: 12, color: "var(--ov-muted)" }} />
          </Tooltip>
        </div>
        {p.clickable ? (
          isMobile ? (
            <Button
              type="text"
              size="small"
              icon={<RightOutlined style={{ fontSize: 11 }} />}
              aria-label={`${p.label}明细`}
              style={{ padding: 0, width: 22, minWidth: 22, height: 22, flexShrink: 0 }}
              onClick={(e) => { e.stopPropagation(); p.onOpen(); }}
            />
          ) : (
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: "auto", fontSize: 12 }}
              onClick={(e) => { e.stopPropagation(); p.onOpen(); }}
            >
              明细
            </Button>
          )
        ) : null}
      </div>
      <Tooltip title={p.fullValue} placement="bottomLeft">
        <div className={styles.kpiValueRow}>
          <span className={styles.kpiValue} data-testid={`${p.testId}-value`}>{p.value}</span>
          {p.unit ? <span className={styles.kpiUnit}>{p.unit}</span> : null}
        </div>
      </Tooltip>
      {p.extraVisual ?? p.spark}
      <div className={styles.kpiFoot}>
        <span>{p.footLeft}</span>
        {p.growth ? <GrowthChip rate={p.growth.rate} label={p.growth.label} /> : null}
      </div>
    </Card>
  );
}
export function OverviewKpis({ data, user, onOpenDrilldown }: Props) {
  const { token } = theme.useToken();
  const { flow, receivables: r, period } = data;
  const c = formatDashboardMoney(flow.contract.amount);
  const inv = formatDashboardMoney(flow.invoice.amount);
  const pay = formatDashboardMoney(flow.payment.amount);
  const ar = formatDashboardMoney(r.totalOpenAmount);
  const overdueShare = sharePercent(r.overdueAmount, r.totalOpenAmount);
  const notDueShare = sharePercent(r.notDueAmount, r.totalOpenAmount);
  const dqShare = Math.max(0, 100 - overdueShare - notDueShare);
  return (
    <section className={styles.kpiGrid} aria-label="统计分析核心指标">
      <KpiCard
        testId="ov-kpi-contract"
        label="新签合同额"
        icon={<FileTextOutlined />}
        iconColor={token.colorPrimary}
        tooltip="所选区间内签订的有效合同（生效中/已完结，排除草稿与迁移零元合同）总额。点击明细逐份核对。"
        value={c.text}
        unit={c.unit}
        fullValue={c.full}
        footLeft={`${flow.contract.count} 份有效合同`}
        growth={{ rate: flow.contract.growthRate, label: period.comparisonLabel }}
        spark={<Sparkline values={data.trend.map((t) => t.contractAmount)} color={token.colorPrimary} />}
        clickable={canOpenDrilldown(user, "contract-sign")}
        onOpen={() => onOpenDrilldown({ type: "contract-sign" })}
      />
      <KpiCard
        testId="ov-kpi-invoice"
        label="已开票净额"
        icon={<AuditOutlined />}
        iconColor={token.colorWarningActive}
        tooltip="所选区间内实际开具的发票净额（含红冲正负抵减）。是区间开票流量，不与区间新签相除充当转化率。"
        value={inv.text}
        unit={inv.unit}
        fullValue={inv.full}
        footLeft={`${flow.invoice.count} 条记录${flow.invoice.negativeCount > 0 ? `（含红冲 ${flow.invoice.negativeCount}）` : ""}`}
        growth={{ rate: flow.invoice.growthRate, label: period.comparisonLabel }}
        spark={<Sparkline values={data.trend.map((t) => t.invoiceAmount)} color={token.colorWarningActive} />}
        clickable={canOpenDrilldown(user, "invoice-issued")}
        onOpen={() => onOpenDrilldown({ type: "invoice-issued" })}
      />
      <KpiCard
        testId="ov-kpi-payment"
        label="已回款额"
        icon={<MoneyCollectOutlined />}
        iconColor={token.colorSuccessActive}
        tooltip="所选区间内到账且状态为已确认/已对账的回款合计，可能包含历史发票的当期回款。"
        value={pay.text}
        unit={pay.unit}
        fullValue={pay.full}
        footLeft={`${flow.payment.count} 笔确认/对账`}
        growth={{ rate: flow.payment.growthRate, label: period.comparisonLabel }}
        spark={<Sparkline values={data.trend.map((t) => t.paymentAmount)} color={token.colorSuccessActive} />}
        clickable={canOpenDrilldown(user, "payment-received")}
        onOpen={() => onOpenDrilldown({ type: "payment-received" })}
      />
      <KpiCard
        testId="ov-kpi-receivable"
        label={period.preset === "custom" ? "区间末未收余额" : "当前未收发票余额"}
        icon={<AccountBookOutlined />}
        iconColor={token.colorError}
        tooltip="截至区间末时点的已开票未核销余额（按当前状态回算）= 逾期 + 未到期 + 异常隔离，不含未挂票预收款。点击按此时点核对明细。"
        value={ar.text}
        unit={ar.unit}
        fullValue={ar.full}
        footLeft={`时点 · 逾期占未收 ${formatPercentNumber(r.overdueRatio)}`}
        extraVisual={(
          <div style={{ marginTop: 8, height: 28, display: "flex", alignItems: "center" }}>
            <div className={styles.profileBar} style={{ margin: 0, height: 9, width: "100%" }}>
              {r.overdueAmount > 0 ? <div className={styles.profileSeg} style={{ width: `${overdueShare}%`, background: token.colorError }} /> : null}
              {r.notDueAmount > 0 ? <div className={styles.profileSeg} style={{ width: `${notDueShare}%`, background: token.colorPrimary }} /> : null}
              {r.dataQualityExcludedAmount > 0 ? <div className={styles.profileSeg} style={{ width: `${dqShare}%`, background: token.colorWarningActive }} /> : null}
            </div>
          </div>
        )}
        clickable={canOpenDrilldown(user, "receivable")}
        onOpen={() => onOpenDrilldown({ type: "receivable", bucket: "all" })}
      />
    </section>
  );
}
