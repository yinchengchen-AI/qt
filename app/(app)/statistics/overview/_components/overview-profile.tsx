"use client";
import { useState } from "react";
import { Card, Segmented, theme } from "antd";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import { buildProfileSlicesModel } from "./overview-view-model";
import styles from "./overview.module.css";
export function OverviewProfile({ data }: { data: StatsOverviewData }) {
  const [mode, setMode] = useState<"scale" | "type">("type");
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const palette = [token.colorPrimary, token.colorSuccess, token.colorWarningActive, token.colorError, token.colorInfo, token.colorTextQuaternary];
  const slices = mode === "scale" ? data.customerProfile.byScale : data.customerProfile.byType;
  const model = buildProfileSlicesModel(slices, data.customerProfile.total);
  return (
    <Card
      size="small"
      className={styles.panel}
      title={(
        <div>
          <div>客户结构画像</div>
          <div className={styles.sectionSub}>时点客户档案 · 分类合计 = 客户总数</div>
        </div>
      )}
      extra={(
        <Segmented<"scale" | "type">
          size="small"
          value={mode}
          onChange={setMode}
          options={[{ value: "type", label: "类型" }, { value: "scale", label: "规模" }]}
        />
      )}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="profile-panel"
      data-mode={mode}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, color: "var(--ov-muted)" }}>客户总数 <strong style={{ fontSize: 22, color: "var(--ov-text)", fontVariantNumeric: "tabular-nums" }}>{data.customerProfile.total}</strong> 家</span>
        <span style={{ fontSize: 12, color: "var(--ov-muted)" }}>区间新增 {data.customers.newInRange} 家</span>
      </div>
      <div className={styles.profileBar} data-testid="profile-stacked-bar">
        {model.filter((s) => s.count > 0).map((s, i) => (
          <div key={`${s.key ?? "null"}-${i}`} className={styles.profileSeg} style={{ width: `${s.ratio}%`, background: palette[i % palette.length] }} />
        ))}
      </div>
      <div className={styles.profileList}>
        {model.map((s, i) => (
          <div key={`${s.key ?? "null"}-${i}`} className={styles.profileRow} data-testid="profile-slice">
            <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <i className={styles.legendDot} style={{ background: palette[i % palette.length] }} />
              {s.label}
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
              <strong style={{ fontVariantNumeric: "tabular-nums" }}>{s.count} 家</strong>
              <span style={{ width: 46, textAlign: "right", fontSize: 12, color: "var(--ov-muted)", fontVariantNumeric: "tabular-nums" }}>{s.ratio.toFixed(1)}%</span>
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}
