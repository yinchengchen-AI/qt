"use client";
import { ProCard } from "@ant-design/pro-components";
import { Button, Space, DatePicker, App as AntdApp } from "antd";
import { Line } from "@ant-design/charts";
import { useCallback, useEffect, useState } from "react";
import { DownloadOutlined, TeamOutlined, FileTextOutlined, AuditOutlined, MoneyCollectOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { StatGrid, type StatItem } from "@/components/ui/stat-grid";
import { AiReportCard } from "@/components/statistics/ai-report-card";
import { EmptyState } from "@/components/ui/empty-state";
import { formatCurrency } from "@/lib/shared/format";
import { downloadExcel } from "@/lib/client/excel-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { toDateRangeQuery } from "@/lib/shared/date-range";

type Series = { month: string; contractAmount: number; invoiceAmount: number; paymentAmount: number }[];
type Overview = {
  contractAmount: number; invoiceAmount: number; paymentAmount: number; unpaidAmount: number;
  invoiceRate: number; paymentRate: number; contractCount: number; invoiceCount: number; paymentCount: number;
};
type DistItem = { key: string; label?: string; count: number };
type Resp = {
  overview: Overview; series: Series;
  customers: { total: number; newInRange: number };
  townDistribution: { town: string | null; count: number }[];
  distribution: { byScale: DistItem[]; byType: DistItem[]; byStatus: DistItem[] };
};

export default function OverviewPage() {
  const { isMobile } = useResponsive();
  const [range, setRange] = useState<[dayjs.Dayjs, dayjs.Dayjs] | null>(null);
  const [data, setData] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { message } = AntdApp.useApp();

  // 图表高度在窄屏上压缩,避免单屏只能看到一根柱子
  const chartHeight = isMobile ? 240 : 320;

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams();
      const { from, to } = toDateRangeQuery(range);
      if (from) qs.set("from", from);
      if (to) qs.set("to", to);
      const r = await fetch(`/api/statistics/overview?${qs}`, { credentials: "include" });
      const j = await r.json();
      if (j.code !== 0) throw new Error(j.message);
      setData(j.data);
    } catch (e) {
      setError((e as Error).message);
    } finally { setLoading(false); }
  }, [range]);

  useEffect(() => { load(); }, [range, load]);

  const download = async () => {
    const qs = new URLSearchParams({ type: "overview" });
    const { from, to } = toDateRangeQuery(range);
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
    // 走 downloadExcel:从服务端 Content-Disposition 拿真实文件名,中文不会被截断
    try {
      await downloadExcel(`/api/statistics/export?${qs}`);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const o = data?.overview;
  const s = data?.series ?? [];
  const cust = data?.customers;
  const { from, to } = toDateRangeQuery(range);

  const lineData = s.flatMap((x) => [
    { month: x.month, value: x.contractAmount, type: "合同额" },
    { month: x.month, value: x.invoiceAmount, type: "已开票额" },
    { month: x.month, value: x.paymentAmount, type: "已回款额" }
  ]);

  const kpis: StatItem[] = [
    { label: "客户总数", icon: <TeamOutlined />, value: cust?.total ?? 0, suffix: "家", description: `${cust?.newInRange ?? 0} 家新增` },
    // formatCurrency 已含 ¥ 符号,不再加 prefix(旧写法 "¥" prefix + formatCurrency 会双 ¥ 且折行)
    { label: "合同额", icon: <FileTextOutlined />, value: formatCurrency(o?.contractAmount ?? 0), description: `共 ${o?.contractCount ?? 0} 份` },
    { label: "已开票额", icon: <AuditOutlined />, value: formatCurrency(o?.invoiceAmount ?? 0), description: `开票率 ${o?.invoiceRate ?? 0}%`, progress: o?.invoiceRate },
    { label: "已回款额", icon: <MoneyCollectOutlined />, value: formatCurrency(o?.paymentAmount ?? 0), description: `回款率 ${o?.paymentRate ?? 0}%`, progress: o?.paymentRate }
  ];

  return (
    <Page>
      <PageHeader
        title="统计分析"
        subtitle="客户、合同、开票、回款 4 维度综合看板;区域维度见「区域统计」"
        actions={
          <Space wrap>
            <DatePicker.RangePicker value={range} onChange={(v) => setRange(v as [dayjs.Dayjs, dayjs.Dayjs] | null)} />
            <Button icon={<DownloadOutlined />} onClick={download}>导出 xlsx</Button>
          </Space>
        }
      />
      {error ? (
        <EmptyState error={{ message: error, onRetry: load }} title="加载失败" />
      ) : (
        <>
          <StatGrid items={kpis} columns={4} loading={loading && !data} />

          <div style={{ marginTop: 24 }}>
            <AiReportCard key={`${from ?? ""}:${to ?? ""}`} from={from} to={to} />
          </div>

          <div style={{ marginTop: 24 }}>
            <PageHeader level="section" title="合同/开票/回款趋势" subtitle="按月统计合同额、已开票额、已回款额" />
            <ProCard>
              {lineData.length > 0 ? (
                <Line data={lineData} xField="month" yField="value" colorField="type" height={chartHeight}
                  autoFit
                  point={{ shapeField: "circle", sizeField: 3 }}
                />
              ) : <EmptyState empty title="暂无趋势数据" description="当前时间范围内尚无合同、开票或回款记录" height={chartHeight} />}
            </ProCard>
          </div>
        </>
      )}
    </Page>
  );
}
