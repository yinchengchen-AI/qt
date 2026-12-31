"use client";
import { useState, type CSSProperties } from "react";
import Link from "next/link";
import useSWR from "swr";
import { Alert, App as AntdApp, Button, Card, DatePicker, Segmented, Skeleton, Tag, Tooltip, Typography, theme } from "antd";
import { CalendarOutlined, DownloadOutlined, PieChartOutlined, ReloadOutlined, TrophyOutlined, WarningOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { EmptyState } from "@/components/ui/empty-state";
import { AiReportCard } from "@/components/statistics/ai-report-card";
import { DrilldownDrawer } from "@/components/statistics/drilldown-drawer";
import { fetchApiData } from "@/lib/client/fetch-api";
import { downloadExcel } from "@/lib/client/excel-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { businessIsoDate } from "@/lib/shared/business-date";
import { formatDateTime } from "@/lib/shared/format";
import type { RangePreset } from "@/lib/shared/date-range";
import type { StatsOverviewData } from "@/lib/types/statistics-overview";
import type { DrilldownTarget } from "@/lib/statistics/drilldown";
import { OverviewKpis } from "./overview-kpis";
import { OverviewTrend } from "./overview-trend";
import { OverviewConversion } from "./overview-conversion";
import { OverviewBreakdown } from "./overview-breakdown";
import { OverviewProfile } from "./overview-profile";
import { OverviewReceivableStrip } from "./overview-receivable-strip";
import {
  buildOverviewExportUrl,
  buildOverviewSummaryRequest,
  canExportStatistics,
  defaultOverviewCustomDays,
  formatPeriodRangeText,
  formatPeriodShortLabel,
  formatSelectionPendingLabel,
  isPeriodMismatch,
  type OverviewRangeSelection,
  type OverviewUserContext
} from "./overview-view-model";
import styles from "./overview.module.css";
const { RangePicker } = DatePicker;
const RANGE_OPTIONS: { value: RangePreset | "custom"; label: string }[] = [
  { value: "month", label: "本月" },
  { value: "quarter", label: "本季" },
  { value: "year", label: "本年" },
  { value: "custom", label: "自定义" }
];
const SUB_LINKS = [
  { href: "/statistics/annual-summary", title: "年度总结", desc: "年度同比与结构", icon: <CalendarOutlined /> },
  { href: "/statistics/aging", title: "账龄分析", desc: "账龄跟进与回款", icon: <PieChartOutlined /> },
  { href: "/statistics/performance", title: "业绩排行", desc: "团队/签约/区域排行", icon: <TrophyOutlined /> },
  { href: "/statistics/data-quality", title: "异常数据", desc: "账龄异常隔离核对", icon: <WarningOutlined /> }
];
export function StatisticsOverviewClient({ user }: { user: OverviewUserContext }) {
  const { token } = theme.useToken();
  const { message } = AntdApp.useApp();
  const { isPhone } = useResponsive();
  const [selection, setSelection] = useState<OverviewRangeSelection>({ kind: "preset", preset: "month" });
  const request = buildOverviewSummaryRequest(selection);
  const summary = useSWR<StatsOverviewData, Error>(request.url, fetchApiData, {
    keepPreviousData: true,
    revalidateOnFocus: false,
    shouldRetryOnError: false
  });
  const [drawer, setDrawer] = useState<{ target: DrilldownTarget; period: StatsOverviewData["period"] } | null>(null);
  const [exporting, setExporting] = useState(false);
  const data = summary.data;
  const modeValue: RangePreset | "custom" = selection.kind === "preset" ? selection.preset : "custom";
  const chartHeight = isPhone ? 240 : 320;
  const periodMismatch = data ? isPeriodMismatch(data.period.key, request.key) : false;
  const vars = {
    "--ov-primary": token.colorPrimary,
    "--ov-on-primary": token.colorWhite,
    "--ov-success": token.colorSuccessActive,
    "--ov-success-bg": token.colorSuccessBg,
    "--ov-warning": token.colorWarningActive,
    "--ov-danger": token.colorError,
    "--ov-danger-bg": token.colorErrorBg,
    "--ov-text": token.colorText,
    "--ov-muted": token.colorTextSecondary,
    "--ov-border": token.colorBorderSecondary,
    "--ov-subtle": token.colorFillQuaternary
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
      setSelection({ kind: "custom", ...defaultOverviewCustomDays() });
    }
  };
  const openDrilldown = (target: DrilldownTarget) => {
    if (!data) return;
    setDrawer({ target, period: data.period });
  };
  const handleExport = async () => {
    if (!data || exporting) return;
    setExporting(true);
    try {
      await downloadExcel(buildOverviewExportUrl(data.period));
      void message.success("统计分析 Excel 已开始下载");
    } catch (e) {
      void message.error((e as Error).message || "导出失败");
    } finally {
      setExporting(false);
    }
  };
  const headerNode = (
    <header className={styles.header}>
      <div className={styles.headerMain}>
        <div className={styles.titleRow}>
          <Typography.Title level={3} className={styles.title}>统计分析</Typography.Title>
          {data ? (
            <Tooltip title={data.meta.rowRestricted ? "SALES / EXPERT 仅统计本人负责的客户与合同" : "覆盖全公司统计范围（SALES/EXPERT 自动收窄为本人）"}>
              <Tag color={data.meta.rowRestricted ? "cyan" : "blue"} style={{ marginInlineEnd: 0 }}>
                {data.meta.rowRestricted ? "本人负责口径" : "全公司口径"}
              </Tag>
            </Tooltip>
          ) : null}
        </div>
        <div className={styles.metaLine}>
          <span>{user.name}</span>
          <span>合同、开票、回款按各自业务日期计入区间；应收为时点存量；转化追踪同批新签合同</span>
          {data ? <span>数据截至 {formatDateTime(data.meta.generatedAt)}</span> : <span>正在加载统计数据…</span>}
          {data && periodMismatch ? <Tag color="orange" style={{ marginInlineEnd: 0 }}>屏幕显示：{formatPeriodShortLabel(data.period)}</Tag> : null}
        </div>
      </div>
      <div className={styles.controls}>
        <Segmented<RangePreset | "custom"> size="small" options={RANGE_OPTIONS} value={modeValue} onChange={handleModeChange} />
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
                  setSelection({ kind: "custom", fromDay: nextFrom, toDay: nextFrom > selection.toDay ? nextFrom : selection.toDay });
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
                  setSelection({ kind: "custom", fromDay: nextTo < selection.fromDay ? nextTo : selection.fromDay, toDay: nextTo });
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
                if (a && b) setSelection({ kind: "custom", fromDay: a.format("YYYY-MM-DD"), toDay: b.format("YYYY-MM-DD") });
              }}
            />
          )
        ) : null}
        <Tooltip title="刷新数据">
          <Button
            size="small"
            icon={<ReloadOutlined spin={summary.isValidating} />}
            aria-label="刷新数据"
            onClick={() => { void summary.mutate(); }}
          />
        </Tooltip>
        {canExportStatistics(user) ? (
          <Button
            size="small"
            type="primary"
            icon={<DownloadOutlined />}
            loading={exporting}
            data-testid="overview-export-button"
            onClick={() => { void handleExport(); }}
          >
            导出 Excel
          </Button>
        ) : null}
      </div>
    </header>
  );
  const subNav = (
    <Card size="small" className={styles.panel} styles={{ body: { padding: isPhone ? "4px 10px" : "8px 12px" } }}>
      <nav aria-label="统计分析子模块" className={styles.quickGrid}>
        {SUB_LINKS.map((item) => (
          <Link key={item.href} href={item.href} className={styles.quickLink}>
            <span className={styles.quickIcon}>{item.icon}</span>
            <span style={{ minWidth: 0 }}>
              <span className={styles.quickTitle}>{item.title}</span>
              <span className={styles.quickDesc} style={{ display: "block" }}>{item.desc}</span>
            </span>
          </Link>
        ))}
      </nav>
    </Card>
  );
  const bannerNode = data ? (
    <div className={styles.alerts} aria-live="polite">
      {summary.isValidating && !summary.error ? (
        <Alert
          type="info"
          showIcon
          title="数据更新中"
          description={periodMismatch ? `正在加载「${formatSelectionPendingLabel(selection)}」，屏幕暂保留 ${formatPeriodShortLabel(data.period)}（${formatPeriodRangeText(data.period)}）结果；点击明细或导出仍按屏幕显示区间。` : undefined}
        />
      ) : null}
      {summary.error ? (
        <Alert
          type="warning"
          showIcon
          title="数据刷新失败，当前展示上次成功结果"
          description={`屏幕当前为 ${formatPeriodShortLabel(data.period)}（${formatPeriodRangeText(data.period)}）；失败原因：${summary.error.message}`}
          action={<Button size="small" onClick={() => { void summary.mutate(); }}>重试</Button>}
        />
      ) : null}
    </div>
  ) : null;
  let content: React.ReactNode = null;
  if (!data && summary.isLoading) {
    content = (
      <>
        <section className={styles.kpiGrid} aria-label="统计加载中">
          {[0, 1, 2, 3].map((i) => <Card key={i} size="small" className={styles.kpiCard}><Skeleton active title paragraph={{ rows: 2 }} /></Card>)}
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
        <EmptyState error={{ message: summary.error.message, onRetry: () => { void summary.mutate(); } }} />
      </Card>
    );
  } else if (data) {
    content = (
      <>
        {bannerNode}
        <div
          className={styles.staleRegion}
          data-testid="overview-data-region"
          data-period-key={data.period.key}
          data-stale={periodMismatch}
          style={{ opacity: periodMismatch ? 0.6 : 1 }}
          aria-busy={periodMismatch || summary.isValidating}
        >
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, fontSize: 13, color: "var(--ov-muted)" }} data-testid="overview-context-strip">
            <span><span>客户总数</span> <strong style={{ color: "var(--ov-text)" }}>{data.customers.total}</strong> 家 · <span>区间新增</span> <strong style={{ color: "var(--ov-text)" }}>{data.customers.newInRange}</strong> 家</span>
            <span>{formatPeriodRangeText(data.period)} · {data.period.comparisonLabel}</span>
          </div>
          <OverviewKpis data={data} user={user} onOpenDrilldown={openDrilldown} />
          <div className={styles.mainGrid}>
            <OverviewTrend data={data} chartHeight={chartHeight} />
            <OverviewConversion data={data} user={user} onOpenDrilldown={openDrilldown} />
          </div>
          <div className={styles.midGrid}>
            <OverviewBreakdown data={data} user={user} onOpenDrilldown={openDrilldown} />
            <OverviewProfile data={data} />
          </div>
          <OverviewReceivableStrip data={data} user={user} onOpenDrilldown={openDrilldown} />
        </div>
        <div style={{ marginTop: 16 }}>
          <AiReportCard key={data.period.key} from={data.period.from} to={data.period.to} />
        </div>
      </>
    );
  }
  return (
    <div className={styles.root} style={vars}>
      <Page>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {headerNode}
          {subNav}
          {content}
        </div>
      </Page>
      <DrilldownDrawer
        target={drawer?.target ?? null}
        period={drawer?.period ?? null}
        endpoint="/api/statistics/drilldown"
        onClose={() => setDrawer(null)}
      />
    </div>
  );
}
