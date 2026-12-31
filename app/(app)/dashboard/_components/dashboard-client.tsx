"use client";

import { useState, type CSSProperties } from "react";
import useSWR from "swr";
import { Alert, Button, Card, DatePicker, Segmented, Skeleton, Tag, Tooltip, Typography, theme } from "antd";
import { BarChartOutlined, ReloadOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { EmptyState } from "@/components/ui/empty-state";
import { AiReportCard } from "@/components/statistics/ai-report-card";
import { fetchApiData } from "@/lib/client/fetch-api";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { businessIsoDate } from "@/lib/shared/business-date";
import { formatDateTime } from "@/lib/shared/format";
import { RESOURCE } from "@/lib/shared/permissions";
import type { RangePreset } from "@/lib/shared/date-range";
import type { DashboardSummary } from "@/lib/types/dashboard";
import { DashboardKpis } from "./dashboard-kpis";
import { DashboardTrend } from "./dashboard-trend";
import { DashboardActionCenter } from "./dashboard-action-center";
import { DashboardReceivables } from "./dashboard-receivables";
import { DashboardFulfillment } from "./dashboard-fulfillment";
import { DashboardTopCustomers } from "./dashboard-top-customers";
import { DashboardDrilldownDrawer } from "./dashboard-drilldown-drawer";
import {
  buildSummaryRequest,
  canReadResource,
  defaultCustomDays,
  formatPeriodRangeText,
  formatPeriodShortLabel,
  formatSelectionPendingLabel,
  isPeriodMismatch,
  isPresetPeriod,
  type DashboardRangeSelection,
  type DashboardUserContext,
  type DrilldownTarget
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

const { RangePicker } = DatePicker;

const RANGE_OPTIONS: { value: RangePreset | "custom"; label: string }[] = [
  { value: "month", label: "本月" },
  { value: "quarter", label: "本季" },
  { value: "year", label: "本年" },
  { value: "custom", label: "自定义" }
];

export function DashboardClient({ user }: { user: DashboardUserContext }) {
  const { token } = theme.useToken();
  const { isPhone } = useResponsive();
  const [selection, setSelection] = useState<DashboardRangeSelection>({ kind: "preset", preset: "month" });
  const request = buildSummaryRequest(selection);
  const summary = useSWR<DashboardSummary, Error>(request.url, fetchApiData, {
    keepPreviousData: true,
    revalidateOnFocus: false,
    shouldRetryOnError: false
  });
  const [drawer, setDrawer] = useState<{ target: DrilldownTarget; period: DashboardSummary["period"] } | null>(null);

  const data = summary.data;
  const modeValue: RangePreset | "custom" = selection.kind === "preset" ? selection.preset : "custom";
  const chartHeight = isPhone ? 240 : 320;
  const periodMismatch = data ? isPeriodMismatch(data.period.key, request.key) : false;

  const themeVars = {
    "--dash-primary": token.colorPrimary,
    "--dash-on-primary": token.colorWhite,
    "--dash-success": token.colorSuccessActive,
    "--dash-success-bg": token.colorSuccessBg,
    "--dash-warning": token.colorWarningActive,
    "--dash-danger": token.colorError,
    "--dash-danger-bg": token.colorErrorBg,
    "--dash-text": token.colorText,
    "--dash-muted": token.colorTextSecondary,
    "--dash-border": token.colorBorderSecondary,
    "--dash-subtle": token.colorFillQuaternary
  } as CSSProperties;

  const handleModeChange = (value: RangePreset | "custom") => {
    if (value !== "custom") {
      setSelection({ kind: "preset", preset: value });
      return;
    }
    if (selection.kind === "custom") return;
    if (data) {
      setSelection({
        kind: "custom",
        fromDay: businessIsoDate(new Date(data.period.from)),
        toDay: businessIsoDate(new Date(data.period.to))
      });
    } else {
      const fallback = defaultCustomDays();
      setSelection({ kind: "custom", ...fallback });
    }
  };

  const openDrilldown = (target: DrilldownTarget) => {
    if (!data) return;
    setDrawer({ target, period: data.period });
  };

  const headerNode = (
    <header className={styles.header}>
      <div className={styles.headerMain}>
        <div className={styles.titleRow}>
          <Typography.Title level={3} className={styles.title}>业务总览</Typography.Title>
          {data ? (
            <Tooltip title={data.meta.rowRestricted ? "当前角色按负责人（ownerUserId）过滤客户与合同统计，仅包含本人负责范围" : "当前角色可查看全公司统计范围（SALES/EXPERT 自动收窄为本人）"}>
              <Tag color={data.meta.rowRestricted ? "cyan" : "blue"} style={{ marginInlineEnd: 0 }}>
                {data.meta.rowRestricted ? "本人负责口径" : "全公司口径"}
              </Tag>
            </Tooltip>
          ) : null}
        </div>
        <div className={styles.metaLine}>
          <span>{user.name}</span>
          <span>合同签订、开票、回款为区间流量；应收与行动为时点存量</span>
          {data ? <span>数据截至 {formatDateTime(data.meta.generatedAt)}</span> : <span>正在加载实时经营数据…</span>}
          {data && periodMismatch ? <Tag color="orange" style={{ marginInlineEnd: 0 }}>屏幕显示：{formatPeriodShortLabel(data.period)}</Tag> : null}
        </div>
      </div>
      <div className={styles.controls}>
        <Segmented<RangePreset | "custom">
          size="small"
          options={RANGE_OPTIONS}
          value={modeValue}
          onChange={handleModeChange}
        />
        {selection.kind === "custom" ? (
          isPhone ? (
            <div className={styles.mobileRange}>
              <DatePicker
                size="small"
                aria-label="开始日期"
                value={dayjs(selection.fromDay)}
                format="YYYY-MM-DD"
                allowClear={false}
                onChange={(d) => {
                  if (!d) return;
                  const nextFrom = d.format("YYYY-MM-DD");
                  setSelection({
                    kind: "custom",
                    fromDay: nextFrom,
                    toDay: nextFrom > selection.toDay ? nextFrom : selection.toDay
                  });
                }}
              />
              <DatePicker
                size="small"
                aria-label="结束日期"
                value={dayjs(selection.toDay)}
                format="YYYY-MM-DD"
                allowClear={false}
                onChange={(d) => {
                  if (!d) return;
                  const nextTo = d.format("YYYY-MM-DD");
                  setSelection({
                    kind: "custom",
                    fromDay: nextTo < selection.fromDay ? nextTo : selection.fromDay,
                    toDay: nextTo
                  });
                }}
              />
            </div>
          ) : (
            <RangePicker
              size="small"
              value={[dayjs(selection.fromDay), dayjs(selection.toDay)]}
              format="YYYY-MM-DD"
              allowClear={false}
              style={{ width: 236, maxWidth: "100%" }}
              onChange={(vals) => {
                const a = vals?.[0];
                const b = vals?.[1];
                if (a && b) {
                  setSelection({ kind: "custom", fromDay: a.format("YYYY-MM-DD"), toDay: b.format("YYYY-MM-DD") });
                }
              }}
            />
          )
        ) : null}
        <Tooltip title="刷新数据">
          <Button
            size="small"
            icon={<ReloadOutlined spin={summary.isValidating} />}
            aria-label="刷新数据"
            onClick={() => {
              void summary.mutate();
            }}
          />
        </Tooltip>
        {canReadResource(user, RESOURCE.STATISTICS) ? (
          <Button size="small" icon={<BarChartOutlined />} href="/statistics/overview">统计报表</Button>
        ) : null}
      </div>
    </header>
  );

  const bannerNode = data ? (
    <div className={styles.alerts} aria-live="polite">
      {summary.isValidating && !summary.error ? (
        <Alert
          type="info"
          showIcon
          title="数据更新中"
          description={periodMismatch ? `正在加载「${formatSelectionPendingLabel(selection)}」，屏幕暂保留 ${formatPeriodShortLabel(data.period)}（${formatPeriodRangeText(data.period)}）结果，点击明细仍按屏幕显示区间核对。` : undefined}
        />
      ) : null}
      {summary.error ? (
        <Alert
          type="warning"
          showIcon
          title="数据刷新失败，当前展示上次成功结果"
          description={`屏幕当前为 ${formatPeriodShortLabel(data.period)}（${formatPeriodRangeText(data.period)}）口径；失败原因：${summary.error.message}`}
          action={(
            <Button
              size="small"
              onClick={() => {
                void summary.mutate();
              }}
            >
              重试
            </Button>
          )}
        />
      ) : null}
    </div>
  ) : null;

  let content: React.ReactNode;
  if (!data && summary.isLoading) {
    content = (
      <>
        <section className={styles.kpiGrid} aria-label="指标加载中">
          {[0, 1, 2, 3].map((i) => (
            <Card key={i} size="small" className={styles.kpiCard}>
              <Skeleton active title paragraph={{ rows: 2 }} />
            </Card>
          ))}
        </section>
        <div className={styles.mainGrid}>
          <Card size="small" className={styles.panel}><Skeleton active paragraph={{ rows: 7 }} /></Card>
          <Card size="small" className={styles.panel}><Skeleton active paragraph={{ rows: 7 }} /></Card>
        </div>
      </>
    );
  } else if (!data && summary.error) {
    content = (
      <Card size="small">
        <EmptyState
          error={{
            message: summary.error.message,
            onRetry: () => {
              void summary.mutate();
            }
          }}
        />
      </Card>
    );
  } else if (data) {
    const aiRangeProps = isPresetPeriod(data.period.preset)
      ? { range: data.period.preset }
      : { from: data.period.from, to: data.period.to };
    content = (
      <>
        {bannerNode}
        <div
          className={styles.staleRegion}
          data-testid="dashboard-data-region"
          data-period-key={data.period.key}
          data-stale={periodMismatch}
          style={{ opacity: periodMismatch ? 0.6 : 1 }}
          aria-busy={periodMismatch || summary.isValidating}
        >
          <div className={styles.contextStrip}>
            <span>
              <span>客户总数</span> <strong style={{ color: "var(--dash-text)" }}>{data.customers.total}</strong> 家
              {" · "}<span>区间新增</span> <strong style={{ color: "var(--dash-text)" }}>{data.customers.newInRange}</strong> 家
            </span>
            <span>{formatPeriodRangeText(data.period)} · {data.period.comparisonLabel}基准已对齐</span>
          </div>
          <DashboardKpis data={data} user={user} onOpenDrilldown={openDrilldown} />
          <div className={styles.mainGrid}>
            <DashboardTrend data={data} chartHeight={chartHeight} />
            <DashboardActionCenter data={data} user={user} onOpenDrilldown={openDrilldown} />
          </div>
          <div className={styles.subGrid}>
            <DashboardReceivables data={data} user={user} onOpenDrilldown={openDrilldown} />
            <DashboardFulfillment data={data} user={user} onOpenDrilldown={openDrilldown} />
            <DashboardTopCustomers data={data} user={user} />
          </div>
        </div>
        {canReadResource(user, RESOURCE.STATISTICS) ? (
          <div style={{ marginTop: 16 }}>
            <AiReportCard
              key={data.period.key}
              collapsible
              periodLabel={formatPeriodShortLabel(data.period)}
              {...aiRangeProps}
            />
          </div>
        ) : null}
      </>
    );
  } else {
    content = null;
  }

  return (
    <div className={styles.root} style={themeVars}>
      <Page>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {headerNode}
          {content}
        </div>
      </Page>
      <DashboardDrilldownDrawer
        target={drawer?.target ?? null}
        period={drawer?.period ?? null}
        onClose={() => setDrawer(null)}
      />
    </div>
  );
}
