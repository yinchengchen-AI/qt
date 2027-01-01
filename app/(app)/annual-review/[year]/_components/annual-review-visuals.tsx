"use client";

import { ArrowDownOutlined, ArrowUpOutlined, MinusOutlined } from "@ant-design/icons";
import type { AnnualReviewMonthPoint } from "@/lib/types/annual-review";
import { easeOutCubic, partialPolylinePoints, staggerProgress } from "@/lib/annual-review/animation";
import { formatAmountParts, formatShare } from "@/lib/annual-review/format";
import { useResponsive } from "@/lib/client/use-breakpoint";
import styles from "./annual-review.module.css";

export const STORY_COLORS = {
  gold: "#e5b85c",
  blue: "#4096ff",
  teal: "#3dbe7a",
  amber: "#f0a35e",
  cyan: "#4cc3d9",
  coral: "#e5685b"
} as const;

export const BAR_PALETTE = [
  STORY_COLORS.gold,
  STORY_COLORS.blue,
  STORY_COLORS.teal,
  STORY_COLORS.amber,
  STORY_COLORS.cyan,
  STORY_COLORS.coral
];

export function YoyBadge({ value, prefix = "同比" }: { value: number | null; prefix?: string }) {
  if (value === null) {
    return (
      <span className={`${styles.yoyBadge} ${styles.yoyFlat}`}>
        <MinusOutlined aria-hidden="true" />
        <span>{prefix} · 上年无有效基数</span>
      </span>
    );
  }
  if (value > 0) {
    return (
      <span className={`${styles.yoyBadge} ${styles.yoyUp}`}>
        <ArrowUpOutlined aria-hidden="true" />
        <span>{prefix} +{value.toFixed(2)}%</span>
      </span>
    );
  }
  if (value < 0) {
    return (
      <span className={`${styles.yoyBadge} ${styles.yoyDown}`}>
        <ArrowDownOutlined aria-hidden="true" />
        <span>{prefix} {value.toFixed(2)}%</span>
      </span>
    );
  }
  return (
    <span className={`${styles.yoyBadge} ${styles.yoyFlat}`}>
      <MinusOutlined aria-hidden="true" />
      <span>{prefix} 0%</span>
    </span>
  );
}

export function AmountKpiCard({
  label,
  amount,
  countText,
  yoy,
  accent,
  t
}: {
  label: string;
  amount: number;
  countText: string;
  yoy: number | null;
  accent: string;
  t: number;
}) {
  const parts = formatAmountParts(amount * easeOutCubic(t));
  return (
    <div className={styles.kpiPanel} style={{ "--accent": accent } as React.CSSProperties}>
      <div className={styles.kpiTop}>
        <span>{label}</span>
      </div>
      <div>
        <div className={styles.kpiValueRow}>
          <span className={styles.kpiNumber}>{parts.value}</span>
          <span className={styles.kpiUnit}>{parts.unit}</span>
        </div>
      </div>
      <div className={styles.kpiMeta}>
        <YoyBadge value={yoy} />
        <span>{countText}</span>
      </div>
    </div>
  );
}

export function MonthlyComboChart({
  series,
  barField,
  barLabel,
  highlightMonth,
  t
}: {
  series: readonly AnnualReviewMonthPoint[];
  barField: "contractAmount" | "invoiceAmount";
  barLabel: string;
  highlightMonth?: string | null;
  t: number;
}) {
  const { isMobile } = useResponsive();
  const width = isMobile ? 430 : 960;
  const height = isMobile ? 270 : 340;
  const left = isMobile ? 46 : 64;
  const right = isMobile ? 10 : 22;
  const top = isMobile ? 24 : 30;
  const bottom = isMobile ? 44 : 48;
  const chartW = width - left - right;
  const chartH = height - top - bottom;

  const allValues = series.flatMap((item) => [item[barField], item.paymentAmount]);
  const rawMin = Math.min(0, ...allValues);
  const rawMax = Math.max(1, ...allValues);
  const minVal = rawMin < 0 ? rawMin * 1.15 : 0;
  const maxVal = rawMax * 1.12;
  const span = maxVal - minVal || 1;
  const yOf = (value: number) => top + ((maxVal - value) / span) * chartH;
  const zeroY = yOf(0);
  const slot = chartW / Math.max(series.length, 1);
  const barWidth = Math.min(isMobile ? 20 : 34, slot * (isMobile ? 0.56 : 0.48));

  const linePoints = series.map((item, index) => ({
    x: left + slot * (index + 0.5),
    y: yOf(item.paymentAmount)
  }));
  const lineT = easeOutCubic(t);
  const drawnLine = partialPolylinePoints(linePoints, lineT);
  const gridTicks = [0, 1, 2, 3, 4].map((i) => minVal + (span * i) / 4);

  return (
    <div className={styles.chartPanel}>
      <div className={styles.toolbarRow} style={{ marginBottom: 4 }}>
        <div className={styles.legendInline}>
          <span><i className={styles.legendDot} style={{ background: STORY_COLORS.blue }} />{barLabel}</span>
          <span><i className={styles.legendDot} style={{ background: STORY_COLORS.teal }} />实收金额（线）</span>
          {highlightMonth ? <span><i className={styles.legendDot} style={{ background: STORY_COLORS.gold }} />峰值月份高亮</span> : null}
        </div>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className={styles.chartSvg} role="img" aria-label={`12 个月${barLabel}柱状与实收折线趋势图`}>
        {gridTicks.map((tick, index) => {
          const y = yOf(tick);
          return (
            <g key={index}>
              <line x1={left} x2={width - right} y1={y} y2={y} stroke="rgba(255,255,255,0.08)" strokeDasharray={index === 0 ? undefined : "4 4"} />
              <text x={left - 6} y={y + 4} textAnchor="end" fill="#8b9bb0" fontSize={isMobile ? 13 : 11}>
                {Math.abs(tick) >= 10_000 ? `${Math.round(tick / 10_000)}万` : Math.round(tick)}
              </text>
            </g>
          );
        })}
        <line x1={left} x2={width - right} y1={zeroY} y2={zeroY} stroke="rgba(255,255,255,0.28)" />
        {series.map((item, index) => {
          const barT = staggerProgress(t, index, series.length);
          const fullY = yOf(item[barField]);
          const fullH = Math.abs(zeroY - fullY);
          const barH = Math.max(0, fullH * barT);
          const barY = item[barField] >= 0 ? zeroY - barH : zeroY;
          const x = left + slot * index + (slot - barWidth) / 2;
          const isPeak = highlightMonth === item.month;
          const monthNum = Number(item.month.slice(5, 7));
          return (
            <g key={item.month}>
              <rect
                x={x}
                y={barY}
                width={barWidth}
                height={barH}
                rx={3}
                fill={isPeak ? STORY_COLORS.gold : STORY_COLORS.blue}
                opacity={isPeak ? 1 : 0.85}
              />
              <text x={x + barWidth / 2} y={height - 16} textAnchor="middle" fill={isPeak ? "#f3d28a" : "#a9b7c9"} fontSize={isMobile ? 13 : 12}>
                {monthNum}月
              </text>
            </g>
          );
        })}
        {drawnLine.length > 1 ? (
          <polyline
            points={drawnLine.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
            fill="none"
            stroke={STORY_COLORS.teal}
            strokeWidth={2.6}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}
        {linePoints.map((point, index) => {
          const visible = lineT >= index / Math.max(linePoints.length - 1, 1);
          if (!visible) return null;
          return <circle key={index} cx={point.x} cy={point.y} r={3.2} fill="#081321" stroke={STORY_COLORS.teal} strokeWidth={2} />;
        })}
      </svg>
    </div>
  );
}

export type StoryBarItem = {
  key: string;
  label: string;
  valueText: string;
  share: number;
};

export function AnimatedBars({
  items,
  t,
  scaleToMax = true,
  showRank = false
}: {
  items: readonly StoryBarItem[];
  t: number;
  scaleToMax?: boolean;
  showRank?: boolean;
}) {
  const maxShare = Math.max(1, ...items.map((item) => Math.max(0, item.share)));
  return (
    <div className={styles.barsList}>
      {items.map((item, index) => {
        const itemT = staggerProgress(t, index, items.length);
        const widthPct = (scaleToMax ? item.share / maxShare : item.share / 100) * 100 * itemT;
        const color = BAR_PALETTE[index % BAR_PALETTE.length]!;
        return (
          <div className={styles.barItem} key={item.key}>
            <div className={styles.barHead}>
              <span className={styles.barLabel} title={item.label}>
                {showRank ? <span className={styles.barRank}>{index + 1}</span> : null}
                <span>{item.label}</span>
              </span>
              <span className={styles.barValue}>{item.valueText}</span>
            </div>
            <div className={styles.barTrack}>
              <div className={styles.barFill} style={{ width: `${Math.max(0, Math.min(100, widthPct))}%`, background: color }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function DonutRing({
  segments,
  centerValue,
  centerLabel,
  t
}: {
  segments: readonly { key: string; label: string; value: number; color: string }[];
  centerValue: string;
  centerLabel: string;
  t: number;
}) {
  const radius = 78;
  const circumference = 2 * Math.PI * radius;
  const total = segments.reduce((sum, item) => sum + Math.max(0, item.value), 0);
  const easedT = easeOutCubic(t);
  let offset = 0;

  return (
    <div className={styles.ringWrap}>
      <div className={styles.ringBox}>
        <svg viewBox="0 0 200 200" className={styles.ringSvg} role="img" aria-label={`${centerLabel}：${centerValue}`}>
          <circle cx={100} cy={100} r={radius} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={20} />
          {total > 0
            ? segments.map((seg) => {
                const ratio = Math.max(0, seg.value) / total;
                const length = circumference * ratio * easedT;
                const dashOffset = -offset;
                offset += length;
                return (
                  <circle
                    key={seg.key}
                    cx={100}
                    cy={100}
                    r={radius}
                    fill="none"
                    stroke={seg.color}
                    strokeWidth={20}
                    strokeDasharray={`${length.toFixed(2)} ${(circumference - length).toFixed(2)}`}
                    strokeDashoffset={dashOffset}
                    transform="rotate(-90 100 100)"
                  />
                );
              })
            : null}
        </svg>
        <div className={styles.ringCenter}>
          <div className={styles.ringCenterValue}>{centerValue}</div>
          <div className={styles.ringCenterLabel}>{centerLabel}</div>
        </div>
      </div>
      <div className={styles.legendInline} style={{ justifyContent: "center" }}>
        {segments.map((seg) => {
          const pct = total > 0 ? (seg.value / total) * 100 : 0;
          return (
            <span key={seg.key}>
              <i className={styles.legendDot} style={{ background: seg.color }} />
              {seg.label} {formatShare(Number(pct.toFixed(1)))}
            </span>
          );
        })}
      </div>
    </div>
  );
}
