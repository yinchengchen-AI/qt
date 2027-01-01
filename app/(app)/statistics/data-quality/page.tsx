"use client";
import { ProTable, type ActionType, type ProColumns } from "@ant-design/pro-components";
import { Alert, App as AntdApp, Button, Modal, Segmented, Space, Table, Tag, Typography } from "antd";
import {
  ExclamationCircleOutlined,
  ReloadOutlined,
  FileProtectOutlined,
  AuditOutlined,
} from "@ant-design/icons";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { StatGrid, type StatItem } from "@/components/ui/stat-grid";
import { EmptyState } from "@/components/ui/empty-state";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/shared/format";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { ACTION, RESOURCE, hasPermissionInList } from "@/lib/shared/permissions";

const { Text } = Typography;

type IssueStatus = "OPEN" | "RESOLVED";

type Item = {
  id: string;
  issueCode: string;
  status: IssueStatus;
  detail: string | null;
  createdAt: string;
  resolvedAt: string | null;
  invoiceId: string;
  invoiceNo: string;
  customerName: string;
  contractNo: string | null;
  ownerName: string | null;
  amount: number;
  actualIssueDate: string | null;
  dueDate: string | null;
};

type Summary = {
  openIssueCount: number;
  resolvedIssueCount: number;
  openInvoiceCount: number;
  openAmount: number;
};

type ReclassifyPreview = {
  apply: boolean;
  issueRows: number;
  affectedInvoices: number;
  byCode: Record<string, { count: number; amount: number }>;
  existingOpen: { issueRows: number; invoiceCount: number; byCode: Record<string, number> };
  createCount: number;
  reopenCount: number;
  autoResolveCount: number;
  updateCount: number;
  unchangedCount: number;
};

const ISSUE_META: Record<string, { label: string; color: string }> = {
  PENDING_INVOICE_NO: { label: "占位发票号", color: "volcano" },
  NO_INVOICE_REQUIRED: { label: "内部无票收据", color: "purple" },
  INVALID_AGING_DATE: { label: "异常账龄日期", color: "orange" },
  DUPLICATE_INVOICE_NO: { label: "历史重复发票号", color: "gold" }
};

const ISSUE_OPTIONS = Object.entries(ISSUE_META).map(([value, meta]) => ({
  value,
  label: meta.label
}));

async function fetchSummary(): Promise<Summary> {
  const r = await fetch("/api/statistics/invoice-data-quality?pageSize=1", {
    credentials: "include"
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(j.message);
  return j.data.summary as Summary;
}

export default function DataQualityPage() {
  const { message: msg } = AntdApp.useApp();
  const { data: session } = useSession();
  const { isMobile } = useResponsive();
  const roleCode = session?.user?.roleCode ?? "";
  const canReclassify =
    hasPermissionInList(session?.user?.permissions, RESOURCE.INVOICE, ACTION.UPDATE) &&
    (roleCode === "ADMIN" || roleCode === "FINANCE");
  const tableRef = useRef<ActionType>(null);
  const [status, setStatus] = useState<IssueStatus>("OPEN");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<ReclassifyPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const postReclassify = async (apply: boolean): Promise<ReclassifyPreview> => {
    const r = await fetch("/api/statistics/invoice-data-quality/reclassify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ apply }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.code !== 0) throw new Error(j.message || "数据质量检测失败");
    return j.data as ReclassifyPreview;
  };

  const openPreview = async () => {
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreview(null);
    setPreviewError(null);
    try {
      setPreview(await postReclassify(false));
    } catch (e) {
      setPreviewError((e as Error).message || "预览检测失败，请重试");
    } finally {
      setPreviewLoading(false);
    }
  };

  const applyReclassify = async () => {
    setApplying(true);
    setPreviewError(null);
    try {
      const result = await postReclassify(true);
      msg.success(
        `检测完成：新增 ${result.createCount}、重开 ${result.reopenCount}、自动关闭 ${result.autoResolveCount}、更新 ${result.updateCount}`,
      );
      setPreviewOpen(false);
      setPreview(null);
      await loadSummary();
      tableRef.current?.reload();
    } catch (e) {
      setPreviewError((e as Error).message || "执行失败，请重试");
    } finally {
      setApplying(false);
    }
  };

  const loadSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      setSummary(await fetchSummary());
    } catch (e) {
      setSummaryError((e as Error).message);
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const request = useCallback(
    async (params: {
      current?: number;
      pageSize?: number;
      issueCode?: string;
      keyword?: string;
    }) => {
      const qs = new URLSearchParams();
      qs.set("page", String(params.current ?? 1));
      qs.set("pageSize", String(params.pageSize ?? 20));
      qs.set("status", status);
      if (params.issueCode) qs.set("issueCode", params.issueCode);
      if (params.keyword) qs.set("keyword", params.keyword);
      const r = await fetch(`/api/statistics/invoice-data-quality?${qs}`, {
        credentials: "include"
      });
      const j = await r.json();
      if (j.code !== 0) throw new Error(j.message);
      return {
        data: (j.data?.list ?? []) as Item[],
        total: j.data?.total ?? 0,
        success: true
      };
    },
    [status]
  );

  const kpis: StatItem[] = [
    {
      label: "待处理记录",
      icon: <ExclamationCircleOutlined />,
      value: summary?.openIssueCount ?? 0,
      suffix: "条",
      description: "仍处于隔离/复核状态"
    },
    {
      label: "涉及发票",
      icon: <AuditOutlined />,
      value: summary?.openInvoiceCount ?? 0,
      suffix: "张",
      description: "按发票去重统计"
    },
    {
      label: "问题发票金额",
      icon: <FileProtectOutlined />,
      value: formatCurrency(summary?.openAmount ?? 0),
      description: "存在待处理问题的发票票面金额"
    },
    {
      label: "已处理记录",
      icon: <ReloadOutlined />,
      value: summary?.resolvedIssueCount ?? 0,
      suffix: "条",
      description: "已完成回填/收口"
    }
  ];

  const columns: ProColumns<Item>[] = [
    {
      title: "关键词",
      dataIndex: "keyword",
      hideInTable: true,
      fieldProps: { placeholder: "申请单号 / 发票号 / 客户 / 合同" }
    },
    {
      title: "问题类型",
      dataIndex: "issueCode",
      valueEnum: Object.fromEntries(ISSUE_OPTIONS.map((o) => [o.value, { text: o.label }])),
      width: 150,
      fixed: !isMobile ? "left" : undefined,
      render: (_, r) => {
        const meta = ISSUE_META[r.issueCode] ?? { label: r.issueCode, color: "default" };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      }
    },
    {
      title: "状态",
      dataIndex: "status",
      search: false,
      width: 90,
      render: (_, r) => (
        <Tag color={r.status === "OPEN" ? "red" : "green"}>
          {r.status === "OPEN" ? "待处理" : "已处理"}
        </Tag>
      )
    },
    {
      title: "发票号 / 申请单号",
      dataIndex: "invoiceNo",
      search: false,
      width: 220,
      fixed: !isMobile ? "left" : undefined,
      render: (_, r) => (
        <Link href={`/invoices/${r.invoiceId}`} style={{ wordBreak: "break-all" }}>
          {r.invoiceNo}
        </Link>
      )
    },
    { title: "客户", dataIndex: "customerName", search: false, width: 200 },
    { title: "合同号", dataIndex: "contractNo", search: false, width: 160 },
    {
      title: "金额",
      dataIndex: "amount",
      search: false,
      width: 130,
      align: "right",
      render: (_, r) => formatCurrency(r.amount)
    },
    {
      title: "开票日",
      dataIndex: "actualIssueDate",
      search: false,
      width: 120,
      render: (_, r) => formatDate(r.actualIssueDate)
    },
    {
      title: "到期日",
      dataIndex: "dueDate",
      search: false,
      width: 120,
      render: (_, r) => formatDate(r.dueDate)
    },
    {
      title: "说明",
      dataIndex: "detail",
      search: false,
      ellipsis: true,
      width: 240,
      render: (_, r) => r.detail ?? <Text type="secondary">-</Text>
    },
    {
      title: "处理时间",
      dataIndex: "resolvedAt",
      search: false,
      width: 170,
      render: (_, r) =>
        r.status === "RESOLVED" ? formatDateTime(r.resolvedAt) : <Text type="secondary">-</Text>
    }
  ];

  return (
    <Page>
      <PageHeader
        title="异常数据"
        subtitle="应收账龄与发票数据质量问题台账：占位发票号、内部无票收据、异常日期与历史重复编号"
        actions={
          <Space wrap>
            {canReclassify ? (
              <Button icon={<ReloadOutlined />} onClick={() => void openPreview()} loading={previewLoading && previewOpen}>
                重新检测数据质量
              </Button>
            ) : null}
            <Segmented<IssueStatus>
              options={[
                { value: "OPEN", label: "待处理" },
                { value: "RESOLVED", label: "已处理" }
              ]}
              value={status}
              onChange={(v) => setStatus(v)}
            />
          </Space>
        }
      />

      <Modal
        title="重新检测数据质量"
        open={previewOpen}
        width={720}
        onCancel={() => { if (!applying) setPreviewOpen(false); }}
        onOk={() => void applyReclassify()}
        okText="确认执行"
        cancelText="取消"
        confirmLoading={applying}
        okButtonProps={{ disabled: previewLoading || !preview }}
        destroyOnHidden
      >
        {previewError ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            title="操作未完成"
            description={previewError}
            action={<Button size="small" onClick={() => void openPreview()} loading={previewLoading}>重新预览</Button>}
          />
        ) : null}
        {previewLoading ? (
          <Alert type="info" showIcon title="正在读取最新发票数据并生成预览，请稍候…" />
        ) : preview ? (
          <Space orientation="vertical" size={12} style={{ width: "100%" }}>
            <Alert
              type="info"
              showIcon
              title="预览未写入任何数据；确认后将在事务内重新读取最新数据并执行"
            />
            <div>
              当前台账 OPEN：<Text strong>{preview.existingOpen.issueRows}</Text> 条（涉及 {preview.existingOpen.invoiceCount} 张）；
              本次规则命中：<Text strong>{preview.issueRows}</Text> 项（涉及 {preview.affectedInvoices} 张）
            </div>
            <Space wrap size={8}>
              <Tag color="blue">将新增 OPEN：{preview.createCount}</Tag>
              <Tag color="orange">将重新打开：{preview.reopenCount}</Tag>
              <Tag color="green">将自动关闭：{preview.autoResolveCount}</Tag>
              <Tag>明细更新：{preview.updateCount}</Tag>
              <Tag>保持不变：{preview.unchangedCount}</Tag>
            </Space>
            <Table
              size="small"
              rowKey="code"
              pagination={false}
              dataSource={Object.keys(ISSUE_META).map((code) => ({ code, ...preview.byCode[code] }))}
              columns={[
                { title: "问题类型", dataIndex: "code", render: (code: string) => ISSUE_META[code]?.label ?? code },
                { title: "本次命中", dataIndex: "count", width: 100, align: "right" },
                { title: "票面金额", dataIndex: "amount", width: 150, align: "right", render: (v: number) => formatCurrency(v) },
                {
                  title: "当前 OPEN",
                  key: "open",
                  width: 110,
                  align: "right",
                  render: (_, row) => preview.existingOpen.byCode[row.code] ?? 0,
                },
              ]}
            />
          </Space>
        ) : null}
      </Modal>

      {summaryError ? (
        <EmptyState error={{ message: summaryError, onRetry: loadSummary }} title="加载失败" />
      ) : (
        <>
          <StatGrid items={kpis} columns={4} loading={summaryLoading && !summary} />
          <div style={{ marginTop: 24 }}>
            <ProTable<Item>
              actionRef={tableRef}
              rowKey="id"
              search={{ labelWidth: "auto", defaultCollapsed: false, layout: isMobile ? "vertical" : undefined }}
              scroll={{ x: "max-content" }}
              pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
              cardBordered={false}
              sticky={isMobile}
              params={{ status }}
              request={request}
              columns={columns}
              options={{ density: !isMobile, fullScreen: !isMobile }}
            />
          </div>
        </>
      )}
    </Page>
  );
}
