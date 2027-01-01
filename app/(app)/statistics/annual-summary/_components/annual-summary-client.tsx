"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { Line } from "@ant-design/charts";
import { ProCard } from "@ant-design/pro-components";
import {
  Alert,
  App as AntdApp,
  Button,
  Col,
  DatePicker,
  Row,
  Space,
  Table,
  Tag,
  Typography
} from "antd";
import {
  AuditOutlined,
  DownloadOutlined,
  FilePdfOutlined,
  FileTextOutlined,
  MoneyCollectOutlined,
  PlayCircleOutlined,
  TeamOutlined
} from "@ant-design/icons";
import dayjs from "dayjs";
import { EmptyState } from "@/components/ui/empty-state";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { StatGrid, type StatItem } from "@/components/ui/stat-grid";
import { AiReportCard } from "@/components/statistics/ai-report-card";
import { downloadExcel } from "@/lib/client/excel-client";
import { fetchApiData } from "@/lib/client/fetch-api";
import { formatCompact, formatCurrency, formatDate, formatDateTime } from "@/lib/shared/format";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { openPrintWindow } from "@/lib/client/print-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { getSummaryReviewTargetYear } from "@/lib/annual-review/campaign";
import type {
  AnnualCustomerRow,
  AnnualOwnerRow,
  AnnualRegionRow,
  AnnualServiceTypeRow,
  AnnualSummaryData
} from "@/lib/types/annual-summary";

const { Text } = Typography;

function growth(value: number | null): { value: string; direction: "up" | "down" | "flat" } {
  if (value === null) return { value: "上年无有效基数", direction: "flat" };
  return {
    value: `同比 ${value > 0 ? "+" : ""}${value}%`,
    direction: value > 0 ? "up" : value < 0 ? "down" : "flat"
  };
}

const moneyColumn = (title: string, key: "contractAmount" | "invoiceAmount" | "paymentAmount") => ({
  title,
  dataIndex: key,
  align: "right" as const,
  render: (value: number) => formatCurrency(value)
});

export function AnnualSummaryClient() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { isMobile } = useResponsive();
  const { message } = AntdApp.useApp();
  const currentYear = new Date().getFullYear();
  const queryYear = Number(searchParams.get("year"));
  const initialYear = Number.isInteger(queryYear) && queryYear >= 2000 && queryYear <= currentYear ? queryYear : currentYear;
  const [year, setYear] = useState(initialYear);
  const [data, setData] = useState<AnnualSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const requestSequence = useRef(0);

  useEffect(() => {
    if (queryYear !== year && Number.isInteger(queryYear) && queryYear >= 2000 && queryYear <= currentYear) {
      setYear(queryYear);
    }
  }, [currentYear, queryYear, year]);

  const load = useCallback(async () => {
    const sequence = ++requestSequence.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchApiData<AnnualSummaryData>(`/api/statistics/annual-summary?year=${year}`);
      if (sequence === requestSequence.current) setData(result);
    } catch (cause) {
      if (sequence === requestSequence.current) {
        setData(null);
        setError((cause as Error).message);
      }
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [year]);

  useEffect(() => {
    setData(null);
    void load();
  }, [load]);

  const changeYear = (value: dayjs.Dayjs | null) => {
    if (!value) return;
    const nextYear = value.year();
    setYear(nextYear);
    router.replace(`${pathname}?year=${nextYear}`, { scroll: false });
  };

  const canExport = Boolean(session?.user.permissions.some((permission) =>
    permission.resource === RESOURCE.STATISTICS && permission.actions.includes(ACTION.EXPORT)
  ));
  const canViewAnnualReview = Boolean(session?.user.permissions.some((permission) =>
    permission.resource === RESOURCE.STATISTICS && permission.actions.includes(ACTION.READ)
  ));
  const reviewTargetYear = getSummaryReviewTargetYear(year);

  const download = async () => {
    setExporting(true);
    try {
      await downloadExcel(`/api/statistics/annual-summary/export?year=${year}`);
    } catch (cause) {
      message.error((cause as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const print = () => {
    try {
      openPrintWindow(`/api/statistics/annual-summary/pdf?year=${year}`);
    } catch (cause) {
      message.error((cause as Error).message);
    }
  };

  const kpis: StatItem[] = data ? [
    {
      label: "合同额",
      icon: <FileTextOutlined />,
      value: formatCompact(data.overview.contractAmount),
      description: `${data.overview.contractCount} 份合同 · 开票率 ${data.overview.invoiceRate}%`,
      delta: growth(data.yoy.contractAmount)
    },
    {
      label: "已开票额",
      icon: <AuditOutlined />,
      value: formatCompact(data.overview.invoiceAmount),
      description: `${data.overview.invoiceCount} 张有效开票`,
      delta: growth(data.yoy.invoiceAmount),
      progress: data.overview.invoiceRate
    },
    {
      label: "已回款额",
      icon: <MoneyCollectOutlined />,
      value: formatCompact(data.overview.paymentAmount),
      description: `已回款/已开票 ${data.overview.paymentRate}%`,
      delta: growth(data.yoy.paymentAmount),
      progress: data.overview.paymentRate
    },
    {
      label: "新增客户",
      icon: <TeamOutlined />,
      value: data.customerStats.newCount,
      suffix: "家",
      description: `成交客户 ${data.customerStats.activeCount} 家（可重叠）`,
      delta: growth(data.yoy.newCustomers)
    }
  ] : [];

  const businessStats: StatItem[] = data ? [
    { label: "新签合同", value: data.contractStats.newCount, suffix: "份", description: "不含续签合同" },
    { label: "续签合同", value: data.contractStats.renewalCount, suffix: "份", description: formatCurrency(data.contractStats.renewalAmount) },
    { label: "Top5 客户集中度", value: `${data.customerStats.top5Concentration}%`, description: "按年度合同额计算" },
    { label: "期末逾期应收", value: formatCompact(data.aging.totalReceivable), description: `90+ 天 ${formatCurrency(data.aging.over90Amount)}（${data.aging.over90Ratio}%）` }
  ] : [];

  const teamColumns = [
    { title: "负责人", dataIndex: "name", render: (name: string, row: AnnualOwnerRow) => <><Text strong>{name}</Text><br /><Text type="secondary">{row.employeeNo ?? "—"}</Text></> },
    { title: "合同数", dataIndex: "contractCount", align: "right" as const },
    moneyColumn("合同额", "contractAmount"),
    moneyColumn("已开票", "invoiceAmount"),
    moneyColumn("已回款", "paymentAmount")
  ];
  const customerColumns = [
    { title: "客户", dataIndex: "name", render: (name: string, row: AnnualCustomerRow) => <><Text strong>{name}</Text><br /><Text type="secondary">{row.code ?? "—"}</Text></> },
    { title: "合同数", dataIndex: "contractCount", align: "right" as const },
    moneyColumn("合同额", "contractAmount"),
    moneyColumn("已开票", "invoiceAmount"),
    moneyColumn("已回款", "paymentAmount")
  ];
  const regionColumns = [
    { title: "区域", dataIndex: "name" },
    { title: "客户数", dataIndex: "customerCount", align: "right" as const },
    { title: "合同数", dataIndex: "contractCount", align: "right" as const },
    moneyColumn("合同额", "contractAmount"),
    moneyColumn("已回款", "paymentAmount")
  ];
  const serviceColumns = [
    { title: "服务类型", dataIndex: "label" },
    { title: "合同数", dataIndex: "contractCount", align: "right" as const },
    moneyColumn("合同额", "contractAmount")
  ];
  const agingColumns = [
    { title: "客户", dataIndex: "name" },
    { title: "逾期发票", dataIndex: "invoiceCount", align: "right" as const },
    { title: "逾期应收", dataIndex: "totalReceivable", align: "right" as const, render: (value: number) => formatCurrency(value) },
    { title: "90+ 天", dataIndex: "over90Amount", align: "right" as const, render: (value: number) => formatCurrency(value) }
  ];
  const trendData = data?.series.flatMap((item) => [
    { month: item.month, value: item.contractAmount, type: "合同额" },
    { month: item.month, value: item.invoiceAmount, type: "已开票额" },
    { month: item.month, value: item.paymentAmount, type: "已回款额" }
  ]) ?? [];

  return (
    <Page>
      <PageHeader
        title={`${year} 年度业绩总结`}
        subtitle={data ? `${data.scopeLabel} · ${formatDate(data.range.from)} 至 ${formatDate(data.range.to)}` : "年度经营复盘与个人述职"}
        actions={
          <Space wrap>
            <DatePicker
              picker="year"
              value={dayjs(`${year}-01-01`)}
              onChange={changeYear}
              allowClear={false}
              disabledDate={(value) => value.year() < 2000 || value.year() > currentYear}
              aria-label="选择年度"
            />
            {canViewAnnualReview ? (
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                href={`/annual-review/${reviewTargetYear}`}
                aria-label={`观看 ${reviewTargetYear} 年度回顾`}
              >
                观看 {reviewTargetYear} 年度回顾
              </Button>
            ) : null}
            {canExport ? <Button icon={<FilePdfOutlined />} onClick={print}>导出 PDF</Button> : null}
            {canExport ? <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void download()}>导出 Excel</Button> : null}
          </Space>
        }
      />

      {error ? <EmptyState error={{ message: error, onRetry: load }} title="年度总结加载失败" /> : null}
      {!error && loading && !data ? <ProCard loading /> : null}
      {!error && data ? (
        <>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            title={`${data.scopeLabel} · 数据截止 ${formatDateTime(data.range.to)} · ${data.historicalNote}`}
          />
          <StatGrid items={kpis} columns={4} loading={loading} />

          <div style={{ marginTop: 24 }}>
            <AiReportCard key={year} year={year} />
          </div>

          <ProCard title="月度合同 / 开票 / 回款趋势" style={{ marginTop: 24 }}>
            {trendData.length > 0 ? (
              <Line
                data={trendData}
                xField="month"
                yField="value"
                colorField="type"
                height={isMobile ? 240 : 320}
                autoFit
                point={{ shapeField: "circle", sizeField: 3 }}
              />
            ) : <EmptyState empty title="暂无年度业务数据" />}
          </ProCard>

          <div style={{ marginTop: 24 }}><StatGrid items={businessStats} columns={4} /></div>

          <Row gutter={[16, 16]} style={{ marginTop: 24 }}>
            {data.team ? (
              <Col xs={24} xl={14}>
                <ProCard title="负责人业绩 Top 10" extra={data.team.length > 10 ? <Tag>共 {data.team.length} 人</Tag> : null}>
                  <Table<AnnualOwnerRow>
                    rowKey="key"
                    columns={teamColumns}
                    dataSource={data.team.slice(0, 10)}
                    pagination={false}
                    size="small"
                    scroll={{ x: 720 }}
                  />
                </ProCard>
              </Col>
            ) : null}
            <Col xs={24} xl={data.team ? 10 : 24}>
              <ProCard title="区域业绩 Top 5">
                <Table<AnnualRegionRow>
                  rowKey="key"
                  columns={regionColumns}
                  dataSource={data.regions.slice(0, 5)}
                  pagination={false}
                  size="small"
                  scroll={{ x: 680 }}
                />
              </ProCard>
            </Col>
          </Row>

          <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
            <Col xs={24} xl={14}>
              <ProCard title="客户贡献 Top 10">
                <Table<AnnualCustomerRow>
                  rowKey="key"
                  columns={customerColumns}
                  dataSource={data.customers.slice(0, 10)}
                  pagination={false}
                  size="small"
                  scroll={{ x: 720 }}
                />
              </ProCard>
            </Col>
            <Col xs={24} xl={10}>
              <ProCard title="服务类型与续签">
                <Table<AnnualServiceTypeRow>
                  rowKey="key"
                  columns={serviceColumns}
                  dataSource={data.contractStats.byServiceType}
                  pagination={false}
                  size="small"
                  scroll={{ x: 420 }}
                />
              </ProCard>
            </Col>
          </Row>

          <ProCard
            title="期末逾期应收 Top 客户"
            style={{ marginTop: 16 }}
            extra={<Button href="/statistics/aging?basis=due" type="link">进入账龄处理</Button>}
          >
            {data.aging.dataQualityExcludedInvoiceCount > 0 ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                title={`另有 ${data.aging.dataQualityExcludedInvoiceCount} 张发票、${formatCurrency(data.aging.dataQualityExcludedAmount)} 因数据质量规则隔离，未计入逾期应收。`}
              />
            ) : null}
            <Table
              rowKey="key"
              columns={agingColumns}
              dataSource={data.aging.customers.slice(0, 5)}
              pagination={false}
              size="small"
              scroll={{ x: 620 }}
              locale={{ emptyText: "期末无逾期应收" }}
            />
          </ProCard>
        </>
      ) : null}
    </Page>
  );
}
