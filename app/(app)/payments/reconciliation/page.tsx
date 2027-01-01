"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { StatGrid } from "@/components/ui/stat-grid";
import { ProTable } from "@ant-design/pro-components";
import type { ActionType } from "@ant-design/pro-components";
import { Button, App as AntdApp, Drawer, Space, Tag, Descriptions, List, Modal, Input, Upload, Select, Alert, Pagination } from "antd";
import { UploadOutlined, SyncOutlined, CloseOutlined, EyeOutlined, InboxOutlined, CopyOutlined, DownloadOutlined } from "@ant-design/icons";
import type { UploadFile } from "antd";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useActionCall } from "@/lib/client/use-action-call";
import { copyToClipboard } from "@/lib/client/copy";
import { formatDateTime, formatCurrency } from "@/lib/shared/format";
import { CurrencyCell, DateTimeCell } from "@/components/ui/table-cells";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import Link from "next/link";
import { useListRequest } from "@/lib/client/use-list-request";
import { parseDelimitedText, getSourceRow } from "@/lib/reconciliation/statement-text";
import { downloadExcel } from "@/lib/client/excel-client";
import { buildImportIssueRows, buildImportIssuePreviewRows } from "@/lib/reconciliation/import-result";

// 对账状态映射
// SUGGESTED 是虚拟状态: 数据上仍是 UNMATCHED, 只是引擎给出了 ≥60 分建议
const MATCH_STATUS_MAP: Record<string, { label: string; color: string }> = {
  UNMATCHED: { label: "待匹配", color: "default" },
  SUGGESTED: { label: "建议匹配", color: "geekblue" },
  AUTO_MATCHED: { label: "自动匹配", color: "processing" },
  CONFIRMED_MATCHED: { label: "已确认", color: "success" },
  MANUAL_MATCHED: { label: "手动匹配", color: "success" },
  IGNORED: { label: "已忽略", color: "warning" },
};

function effectiveStatus(row: { matchStatus: string; matchScore?: number | string | null }): string {
  if (row.matchStatus === "UNMATCHED" && Number(row.matchScore) >= 60) return "SUGGESTED";
  return row.matchStatus;
}

const SEVERITY_MAP: Record<string, { label: string; color: string }> = {
  LOW: { label: "低", color: "default" },
  MEDIUM: { label: "中", color: "warning" },
  HIGH: { label: "高", color: "danger" },
  CRITICAL: { label: "严重", color: "danger" },
};

const DISCREPANCY_TYPE_MAP: Record<string, string> = {
  AMOUNT_MISMATCH: "金额不符",
  DUPLICATE_REF: "重复流水",
  UNMATCHED_TRANSACTION: "未匹配流水",
  OVER_PAYMENT: "超额回款",
  UNDER_PAYMENT: "回款不足",
};

type BankTransactionRow = {
  id: string;
  bankRefNo: string;
  transactionDate: string;
  amount: string;
  direction: string;
  currency?: string;
  accountNo?: string;
  counterpartyName?: string;
  counterpartyAccount?: string;
  summary?: string;
  matchStatus: string;
  matchScore?: number;
  matchReason?: string;
  payment?: {
    id: string;
    paymentNo: string;
    amount: string;
    status: string;
    invoice?: { invoiceNo: string | null; applicationNo?: string | null } | null;
    contract?: { contractNo: string } | null;
    customer?: { name: string } | null;
  } | null;
};

type Candidate = {
  payment: {
    id: string;
    paymentNo: string;
    amount: string;
    status: string;
    receivedAt: string;
    invoice?: { invoiceNo: string } | null;
    contract?: { contractNo: string } | null;
    customer?: { name: string } | null;
  };
  score: number;
  reasons: string[];
};

type SummaryData = {
  unmatchedCount: number;
  suggestedCount: number;
  autoMatchedCount: number;
  confirmedCount: number;
  ignoredCount: number;
  discrepancyCount: number;
};

type ImportBatchResult = {
  batchId: string;
  total: number;
  success: number;
  skipped: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
  skippedRows?: Array<{ row: number; message: string }>;
};

type DiscrepancyItem = {
  id: string;
  type: string;
  severity: string;
  description: string;
  status: string;
  expectedAmount?: string;
  actualAmount?: string;
  difference?: string;
  resolution?: string | null;
  paymentId?: string | null;
  bankTransactionId?: string | null;
  invoiceId?: string | null;
  createdAt: string;
};

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const escape = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map(escape).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ReconciliationPage() {
  const { isMobile } = useResponsive();
  const { message, modal } = AntdApp.useApp();
  const { data: session } = useSession();
  const actionRef = useRef<ActionType>(undefined);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedTx, setSelectedTx] = useState<BankTransactionRow | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [manualPaymentId, setManualPaymentId] = useState<string>();
  const [manualOptions, setManualOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [manualSearching, setManualSearching] = useState(false);
  const [manualMatching, setManualMatching] = useState(false);
  const manualSelectedRef = useRef<{ id: string; label: string } | null>(null);
  const manualSearchSeqRef = useRef(0);
  const manualSearchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importAccountNo, setImportAccountNo] = useState("");
  const [importFileList, setImportFileList] = useState<UploadFile[]>([]);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportBatchResult | null>(null);
  const [batchMatching, setBatchMatching] = useState(false);
  const [discrepancyDrawerOpen, setDiscrepancyDrawerOpen] = useState(false);

  useEffect(() => () => {
    if (manualSearchTimerRef.current) clearTimeout(manualSearchTimerRef.current);
  }, []);

  const loadManualPaymentOptions = useCallback(async (keyword: string) => {
    const seq = ++manualSearchSeqRef.current;
    setManualSearching(true);
    try {
      const qs = new URLSearchParams({ page: "1", pageSize: "100", status: "PLANNED,CONFIRMED" });
      if (keyword.trim()) qs.set("keyword", keyword.trim());
      const res = await fetch(`/api/payments?${qs}`, { credentials: "include" });
      const j = await res.json();
      if (seq !== manualSearchSeqRef.current) return;
      if (j.code !== 0) {
        message.error(j.message ?? "回款列表加载失败");
        return;
      }
      type PaymentRow = {
        id: string;
        paymentNo: string;
        amount: string;
        status: string;
        bankRefNo?: string | null;
        contract?: { customerName?: string | null } | null;
      };
      const mapped = ((j.data?.list ?? []) as PaymentRow[]).map((p) => ({
        value: p.id,
        label: `${p.paymentNo} · ${formatCurrency(p.amount)} · ${p.contract?.customerName || "—"} · ${p.status === "PLANNED" ? "待确认" : "已确认"}${p.bankRefNo ? ` · ${p.bankRefNo}` : ""}`,
      }));
      const selected = manualSelectedRef.current;
      if (selected && !mapped.some((o) => o.value === selected.id)) {
        mapped.unshift({ value: selected.id, label: selected.label });
      }
      setManualOptions(mapped);
    } catch (e) {
      if (seq === manualSearchSeqRef.current) message.error("搜索回款失败: " + (e as Error).message);
    } finally {
      if (seq === manualSearchSeqRef.current) setManualSearching(false);
    }
  }, [message]);

  const scheduleManualSearch = (keyword: string) => {
    if (manualSearchTimerRef.current) clearTimeout(manualSearchTimerRef.current);
    manualSearchTimerRef.current = setTimeout(() => void loadManualPaymentOptions(keyword), 300);
  };

  const resetManualSelection = () => {
    setManualPaymentId(undefined);
    manualSelectedRef.current = null;
  };

  const { data: summary, mutate: mutateSummary } = useSWR<SummaryData>(
    "/api/reconciliation/summary"
  );

  const isFinance = (session?.user?.roleCode === "FINANCE" || session?.user?.roleCode === "ADMIN")
    && hasPermissionInList(session?.user?.permissions, RESOURCE.RECONCILIATION, ACTION.UPDATE);
  const canImport = isFinance && hasPermissionInList(session?.user?.permissions, RESOURCE.RECONCILIATION, ACTION.CREATE);

  // 深链支持: /payments/reconciliation?txId=<id> (消息中心跳转 / [id] 重定向过来)
  // 自动拉详情并打开 Drawer, 与列表里点流水号的行为一致
  const searchParams = useSearchParams();
  const focusHandledRef = useRef<string | null>(null);
  useEffect(() => {
    const txId = searchParams.get("txId");
    if (!txId || focusHandledRef.current === txId) return;
    focusHandledRef.current = txId;
    (async () => {
      try {
        const res = await fetch(`/api/reconciliation/transactions/${txId}`, { credentials: "include" });
        const j = await res.json();
        if (j.code === 0) {
          setSelectedTx(j.data);
          setCandidates(j.data.candidates ?? []);
          resetManualSelection();
          setDrawerOpen(true);
          void loadManualPaymentOptions("");
        } else {
          message.error("打开流水详情失败: " + (j.message ?? "未知错误"));
        }
      } catch (e) {
        message.error("打开流水详情失败: " + (e as Error).message);
      }
    })();
  }, [searchParams, message, loadManualPaymentOptions]);

  // 所有写操作后统一刷新: 统计卡 + 流水表格
  const reloadAll = () => {
    void mutateSummary();
    actionRef.current?.reload();
  };

  const { run: runAction } = useActionCall({
    baseUrl: "/api/reconciliation/transactions",
    reload: reloadAll,
    formatSuccessMessage: (_action, data) => {
      const d = data as { action?: string; matchStatus?: string } | undefined;
      if (d?.action === "AUTO_MATCHED") return "已自动匹配，待财务确认";
      if (d?.action === "SUGGESTED") return "已给出候选建议，请确认匹配";
      if (d?.action === "NO_MATCH") return "未找到合适的自动匹配，可在详情中手工选择回款";
      if (d?.matchStatus === "CONFIRMED_MATCHED") return "匹配已确认";
      if (d?.matchStatus === "MANUAL_MATCHED") return "已手工匹配";
      if (d?.matchStatus === "UNMATCHED") return "已恢复为待匹配";
      if (d?.matchStatus === "IGNORED") return "已忽略该流水";
      return "操作成功";
    },
  });

  const refreshSelectedTx = async (id: string) => {
    try {
      const res = await fetch(`/api/reconciliation/transactions/${id}`, { credentials: "include" });
      const j = await res.json();
      if (j.code === 0) {
        setSelectedTx(j.data);
        setCandidates(j.data.candidates ?? []);
      }
    } catch {
      // 刷新失败不打断操作, 表格已 reload
    }
  };

  const handleAutoMatch = async (id: string) => {
    const okFlag = await runAction(`${id}/match`, { action: "auto-match" });
    if (okFlag && selectedTx?.id === id) await refreshSelectedTx(id);
  };

  const handleConfirmMatch = async (txId: string, paymentId: string) => {
    const okFlag = await runAction(`${txId}/match`, { action: "confirm-match", paymentId });
    if (okFlag) setDrawerOpen(false);
  };

  const handleManualMatch = async () => {
    if (!selectedTx || !manualPaymentId) {
      message.warning("请先选择要匹配的回款记录");
      return;
    }
    setManualMatching(true);
    try {
      const okFlag = await runAction(`${selectedTx.id}/match`, { action: "manual-match", paymentId: manualPaymentId });
      if (okFlag) {
        resetManualSelection();
        setDrawerOpen(false);
      }
    } finally {
      setManualMatching(false);
    }
  };

  const confirmUnmatch = (id: string, currentStatus: string) => {
    const isIgnored = currentStatus === "IGNORED";
    modal.confirm({
      title: isIgnored ? "恢复为待匹配流水？" : "取消这条流水的匹配？",
      content: isIgnored
        ? "恢复后该流水会重新参与自动匹配。"
        : "若本次匹配推进了回款入账状态，取消后会回滚到匹配前状态并清除写入的银行流水号。",
      okText: isIgnored ? "确认恢复" : "确认取消匹配",
      okButtonProps: { danger: !isIgnored },
      cancelText: "返回",
      onOk: async () => {
        const okFlag = await runAction(`${id}/match`, { action: "unmatch" });
        if (!okFlag) throw new Error("操作未完成");
        if (selectedTx?.id === id) await refreshSelectedTx(id);
      },
    });
  };

  const confirmIgnore = (id: string) => {
    modal.confirm({
      title: "忽略这条银行流水？",
      content: "适用于内部划转等非销售回款流水；忽略后仍可在列表中恢复为待匹配。",
      okText: "确认忽略",
      cancelText: "取消",
      onOk: async () => {
        const okFlag = await runAction(`${id}/match`, { action: "ignore" });
        if (!okFlag) throw new Error("操作未完成");
        if (selectedTx?.id === id) await refreshSelectedTx(id);
      },
    });
  };

  const handleBatchMatch = async () => {
    if (batchMatching) return;
    setBatchMatching(true);
    try {
      const res = await fetch("/api/reconciliation/transactions/batch-match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({}),
      });
      const j = await res.json();
      if (j.code === 0) {
        message.success(`批量匹配完成：自动匹配 ${j.data.matched} 条，建议确认 ${j.data.suggested} 条，未匹配 ${j.data.unmatched} 条`);
        reloadAll();
      } else {
        message.error(j.message);
      }
    } catch (e) {
      message.error("批量匹配失败: " + (e as Error).message);
    } finally {
      setBatchMatching(false);
    }
  };

  /** 粘贴区内容 → 行记录: JSON 数组, 或从 Excel 直接复制的表格文本 (TSV/CSV, 首行表头) */
  const parseImportText = (text: string): { rows: Array<Record<string, unknown>>; sourceRows: number[] } => {
    const trimmed = text.trim();
    if (!trimmed) throw new Error("请粘贴流水数据, 或选择文件上传");
    if (trimmed.startsWith("[")) {
      const rows = JSON.parse(trimmed);
      if (!Array.isArray(rows)) throw new Error("请输入 JSON 数组格式");
      return { rows, sourceRows: rows.map((_, i) => i + 1) };
    }
    // 传原文而非 trim 后的文本，保留前导/中间空行的真实物理行号
    const rows = parseDelimitedText(text);
    if (rows.length === 0) throw new Error("未解析到数据行（首行须为表头, 如: 流水号 交易日期 金额）");
    return { rows, sourceRows: rows.map((r, i) => getSourceRow(r, i + 2)) };
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      let res: Response;
      if (importFileList.length > 0 && importFileList[0]!.originFileObj) {
        // 文件导入: 服务端解析 .xlsx / .csv
        const form = new FormData();
        form.append("file", importFileList[0]!.originFileObj);
        if (importAccountNo.trim()) form.append("accountNo", importAccountNo.trim());
        res = await fetch("/api/reconciliation/import", {
          method: "POST",
          credentials: "include",
          body: form,
        });
      } else {
        const parsedInput = parseImportText(importText);
        res = await fetch("/api/reconciliation/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            rows: parsedInput.rows,
            sourceRows: parsedInput.sourceRows,
            accountNo: importAccountNo.trim() || undefined,
          }),
        });
      }
      const j = await res.json().catch(() => null);
      if (res.ok && j?.code === 0) {
        const result = j.data as ImportBatchResult;
        setImportResult(result);
        reloadAll();
        if (result.failed === 0 && result.skipped === 0) {
          message.success(`成功导入 ${result.success} 条流水`);
          setImportModalOpen(false);
          setImportText("");
          setImportFileList([]);
          setImportResult(null);
        } else {
          message.warning(`新增 ${result.success} 条，跳过重复 ${result.skipped} 条，失败 ${result.failed} 条；未关闭窗口，可修正后直接重试`);
        }
      } else {
        message.error(j?.message ?? `导入失败（HTTP ${res.status}）`);
      }
    } catch (e) {
      message.error("导入失败: " + (e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const openTxDetail = async (tx: BankTransactionRow) => {
    setSelectedTx(tx);
    resetManualSelection();
    setDrawerOpen(true);
    void loadManualPaymentOptions("");
    if (tx.matchStatus === "UNMATCHED") {
      await refreshSelectedTx(tx.id);
    } else {
      setCandidates([]);
    }
  };

  const columns = [
    {
      title: "交易日期",
      dataIndex: "transactionDate",
      width: 120,
      search: false,
      render: (_: unknown, r: BankTransactionRow) => <DateTimeCell value={r.transactionDate} />,
    },
    {
      title: "流水号",
      dataIndex: "bankRefNo",
      width: 180,
      search: false,
      render: (_: unknown, r: BankTransactionRow) => (
        <Link href={`/payments/reconciliation?txId=${r.id}`} onClick={(e) => { e.preventDefault(); openTxDetail(r); }}>
          {r.bankRefNo}
        </Link>
      ),
    },
    {
      title: "本方账号",
      dataIndex: "accountNo",
      width: 150,
      ellipsis: true,
      search: false,
      render: (_: unknown, r: BankTransactionRow) => r.accountNo || "—",
    },
    {
      title: "金额",
      dataIndex: "amount",
      width: 170,
      search: false,
      render: (_: unknown, r: BankTransactionRow) => (
        <Space size={4}>
          <Tag color={r.direction === "OUT" ? "orange" : "green"}>{r.direction === "OUT" ? "支" : "收"}</Tag>
          <CurrencyCell value={r.amount} />
        </Space>
      ),
    },
    {
      title: "币种",
      dataIndex: "currency",
      width: 80,
      search: false,
      render: (_: unknown, r: BankTransactionRow) => r.currency || "CNY",
    },
    {
      title: "对方户名",
      dataIndex: "counterpartyName",
      width: 160,
      ellipsis: true,
      search: false,
    },
    {
      title: "摘要",
      dataIndex: "summary",
      width: 180,
      ellipsis: true,
      search: false,
    },
    {
      title: "匹配状态",
      dataIndex: "matchStatus",
      width: 110,
      search: false,
      render: (_: unknown, r: BankTransactionRow) => {
        const key = effectiveStatus(r);
        const meta = MATCH_STATUS_MAP[key] ?? { label: r.matchStatus, color: "default" };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: "匹配分数",
      dataIndex: "matchScore",
      width: 90,
      search: false,
      render: (_: unknown, r: BankTransactionRow) =>
        r.matchScore != null ? <Tag color={Number(r.matchScore) >= 80 ? "green" : Number(r.matchScore) >= 60 ? "blue" : "default"}>{r.matchScore}分</Tag> : "—",
    },
    {
      title: "关联回款",
      dataIndex: ["payment", "paymentNo"],
      width: 140,
      search: false,
      render: (_: unknown, r: BankTransactionRow) =>
        r.payment ? (
          <Link href={`/payments/${r.payment.id}`}>{r.payment.paymentNo}</Link>
        ) : (
          <span style={{ color: "var(--qt-text-disabled)" }}>—</span>
        ),
    },
    {
      title: "操作",
      width: 240,
      search: false,
      fixed: isMobile ? undefined : ("right" as const),
      render: (_: unknown, r: BankTransactionRow) => (
        <Space size={4} wrap>
          <Button size="small" icon={<EyeOutlined />} onClick={() => openTxDetail(r)}>
            详情
          </Button>
          {r.matchStatus === "UNMATCHED" && isFinance && (
            <Button size="small" type="primary" icon={<SyncOutlined />} onClick={() => handleAutoMatch(r.id)}>
              匹配
            </Button>
          )}
          {r.matchStatus === "AUTO_MATCHED" && r.payment && isFinance && (
            <Button size="small" type="primary" onClick={() => handleConfirmMatch(r.id, r.payment!.id)}>
              确认
            </Button>
          )}
          {r.matchStatus === "IGNORED" && isFinance && (
            <Button size="small" onClick={() => confirmUnmatch(r.id, r.matchStatus)}>
              恢复
            </Button>
          )}
          {(r.matchStatus === "AUTO_MATCHED" || r.matchStatus === "CONFIRMED_MATCHED" || r.matchStatus === "MANUAL_MATCHED") && isFinance && (
            <Button size="small" icon={<CloseOutlined />} onClick={() => confirmUnmatch(r.id, r.matchStatus)}>
              取消
            </Button>
          )}
        </Space>
      ),
    },
  ];

  const importIssueRows = importResult ? buildImportIssueRows(importResult) : [];

  return (
    <Page>
      <PageHeader
        title="对账中心"
        subtitle="银行流水导入、自动匹配、差异处理与对账确认"
        actions={
          <Space wrap>
            {canImport && (
              <Button icon={<UploadOutlined />} onClick={() => setImportModalOpen(true)}>
                导入流水
              </Button>
            )}
            {isFinance && (
              <Button type="primary" icon={<SyncOutlined />} onClick={handleBatchMatch} loading={batchMatching}>
                批量自动匹配
              </Button>
            )}
            <Button onClick={() => setDiscrepancyDrawerOpen(true)}>
              差异处理 ({summary?.discrepancyCount ?? 0})
            </Button>
          </Space>
        }
      />

      <StatGrid
        columns={6}
        mobileColumns={2}
        items={[
          { label: "待匹配", value: summary?.unmatchedCount ?? 0 },
          { label: "建议匹配", value: summary?.suggestedCount ?? 0 },
          { label: "自动匹配待确认", value: summary?.autoMatchedCount ?? 0 },
          { label: "已确认匹配", value: summary?.confirmedCount ?? 0 },
          { label: "已忽略", value: summary?.ignoredCount ?? 0 },
          { label: "待处理差异", value: summary?.discrepancyCount ?? 0 },
        ]}
      />

      <div style={{ marginTop: 16 }}>
        <ProTable<BankTransactionRow>
          rowKey="id"
          actionRef={actionRef}
          search={{
            labelWidth: "auto",
            defaultCollapsed: isMobile,
            layout: isMobile ? "vertical" : undefined,
          }}
          scroll={{ x: "max-content" }}
          pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
          cardBordered={false}
          sticky={isMobile}
          request={async (params) => {
            const qs = new URLSearchParams();
            qs.set("page", String(params.current ?? 1));
            qs.set("pageSize", String(params.pageSize ?? 20));
            if (params.keyword) qs.set("keyword", String(params.keyword));
            if (params.matchStatus) qs.set("matchStatus", String(params.matchStatus));
            if (params.direction) qs.set("direction", String(params.direction));
            if (params.startDate) qs.set("startDate", String(params.startDate));
            if (params.endDate) qs.set("endDate", String(params.endDate));
            try {
              const res = await fetch(`/api/reconciliation/transactions?${qs}`, { credentials: "include" });
              const j = await res.json();
              if (j.code !== 0) {
                message.error(j.message ?? "流水列表加载失败");
                return { data: [], total: 0, success: false };
              }
              return {
                data: j.data?.list ?? [],
                total: j.data?.total ?? 0,
                success: true,
              };
            } catch (e) {
              message.error("流水列表加载失败: " + (e as Error).message);
              return { data: [], total: 0, success: false };
            }
          }}
          columns={[
            {
              title: "关键词",
              dataIndex: "keyword",
              hideInTable: true,
              fieldProps: { placeholder: "流水号 / 对方户名 / 摘要" },
            },
            {
              title: "收支方向",
              dataIndex: "direction",
              hideInTable: true,
              valueType: "select",
              fieldProps: {
                options: [
                  { label: "收入", value: "IN" },
                  { label: "支出", value: "OUT" },
                ],
                allowClear: true,
                placeholder: "全部方向",
              },
            },
            {
              title: "匹配状态",
              dataIndex: "matchStatus",
              hideInTable: true,
              valueEnum: {
                UNMATCHED: { text: "待匹配" },
                SUGGESTED: { text: "建议匹配" },
                AUTO_MATCHED: { text: "自动匹配" },
                CONFIRMED_MATCHED: { text: "已确认" },
                MANUAL_MATCHED: { text: "手动匹配" },
                IGNORED: { text: "已忽略" },
              },
            },
            {
              title: "交易日期",
              dataIndex: "dateRange",
              hideInTable: true,
              valueType: "dateRange",
              search: {
                transform: (value: [string, string]) => ({ startDate: value[0], endDate: value[1] }),
              },
            },
            ...columns,
          ]}
          options={{
            density: !isMobile,
            fullScreen: !isMobile,
          }}
        />
      </div>

      {/* 流水详情 Drawer */}
      <Drawer
        title={`流水详情 · ${selectedTx?.bankRefNo ?? ""}`}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={isMobile ? "100%" : 720}
      >
        {selectedTx && (
          <div>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="交易日期">{formatDateTime(selectedTx.transactionDate)}</Descriptions.Item>
              <Descriptions.Item label="收支方向">
                <Tag color={selectedTx.direction === "OUT" ? "orange" : "green"}>
                  {selectedTx.direction === "OUT" ? "支出 (OUT)" : "收入 (IN)"}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="金额">{formatCurrency(selectedTx.amount)}</Descriptions.Item>
              <Descriptions.Item label="币种">{selectedTx.currency || "CNY"}</Descriptions.Item>
              <Descriptions.Item label="流水号">{selectedTx.bankRefNo}</Descriptions.Item>
              <Descriptions.Item label="对方户名">{selectedTx.counterpartyName ?? "—"}</Descriptions.Item>
              <Descriptions.Item label="本方账号">{selectedTx.accountNo || "—"}</Descriptions.Item>
              <Descriptions.Item label="对方账号">{selectedTx.counterpartyAccount || "—"}</Descriptions.Item>
              <Descriptions.Item label="摘要" span={2}>{selectedTx.summary ?? "—"}</Descriptions.Item>
              <Descriptions.Item label="匹配状态" span={2}>
                <Tag color={MATCH_STATUS_MAP[effectiveStatus(selectedTx)]?.color}>
                  {MATCH_STATUS_MAP[effectiveStatus(selectedTx)]?.label ?? selectedTx.matchStatus}
                </Tag>
                {selectedTx.matchScore != null && (
                  <Tag color="blue" style={{ marginLeft: 8 }}>{selectedTx.matchScore}分</Tag>
                )}
              </Descriptions.Item>
              {selectedTx.matchReason && (
                <Descriptions.Item label="匹配依据" span={2}>{selectedTx.matchReason}</Descriptions.Item>
              )}
            </Descriptions>

            {selectedTx.payment && (
              <div style={{ marginTop: 16 }}>
                <h4>已匹配回款</h4>
                <Descriptions column={2} size="small" bordered>
                  <Descriptions.Item label="回款单号">
                    <Link href={`/payments/${selectedTx.payment.id}`}>{selectedTx.payment.paymentNo}</Link>
                  </Descriptions.Item>
                  <Descriptions.Item label="金额">{formatCurrency(selectedTx.payment.amount)}</Descriptions.Item>
                  <Descriptions.Item label="发票号">
                    {selectedTx.payment.invoice?.invoiceNo || selectedTx.payment.invoice?.applicationNo || "—"}
                  </Descriptions.Item>
                  <Descriptions.Item label="合同号">{selectedTx.payment.contract?.contractNo ?? "—"}</Descriptions.Item>
                  <Descriptions.Item label="客户">{selectedTx.payment.customer?.name ?? "—"}</Descriptions.Item>
                </Descriptions>
              </div>
            )}

            {candidates.length > 0 && selectedTx.matchStatus === "UNMATCHED" && (
              <div style={{ marginTop: 16 }}>
                <h4>候选匹配（按分数排序）</h4>
                <List
                  dataSource={candidates}
                  renderItem={(c) => (
                    <List.Item
                      actions={[
                        <Button
                          key="confirm"
                          type="primary"
                          size="small"
                          onClick={() => handleConfirmMatch(selectedTx.id, c.payment.id)}
                          disabled={!isFinance}
                        >
                          确认匹配
                        </Button>,
                      ]}
                    >
                      <List.Item.Meta
                        title={
                          <Space>
                            <span>{c.payment.paymentNo}</span>
                            <Tag color={c.score >= 80 ? "green" : "blue"}>{c.score}分</Tag>
                          </Space>
                        }
                        description={
                          <div>
                            <div>金额: {formatCurrency(c.payment.amount)} | 客户: {c.payment.customer?.name ?? "—"}</div>
                            <div style={{ fontSize: 12, color: "#999" }}>{c.reasons.join(" · ")}</div>
                          </div>
                        }
                      />
                    </List.Item>
                  )}
                />
              </div>
            )}

            {isFinance && (selectedTx.matchStatus === "UNMATCHED" || selectedTx.matchStatus === "AUTO_MATCHED") && (
              <div style={{ marginTop: 16 }}>
                <h4 style={{ marginBottom: 4 }}>手工指定回款</h4>
                <div style={{ fontSize: 12, color: "var(--qt-text-muted)", marginBottom: 8 }}>
                  候选列表中没有目标回款时，可搜索待确认或已确认的回款单进行匹配
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Select
                    showSearch
                    allowClear
                    value={manualPaymentId}
                    placeholder="回款单号 / 客户名称 / 银行流水号"
                    filterOption={false}
                    onSearch={scheduleManualSearch}
                    onOpenChange={(open) => {
                      if (open && manualOptions.length === 0) void loadManualPaymentOptions("");
                    }}
                    loading={manualSearching}
                    options={manualOptions}
                    onChange={(value) => {
                      setManualPaymentId(value);
                      const opt = manualOptions.find((o) => o.value === value);
                      manualSelectedRef.current = value ? { id: value, label: opt?.label ?? String(value) } : null;
                    }}
                    style={{ flex: 1, minWidth: 240 }}
                  />
                  <Button type="primary" onClick={() => void handleManualMatch()} disabled={!manualPaymentId} loading={manualMatching}>
                    手工匹配
                  </Button>
                </div>
              </div>
            )}

            <div style={{ marginTop: 24 }}>
              <Space wrap>
                {selectedTx.matchStatus === "UNMATCHED" && isFinance && (
                  <>
                    <Button type="primary" onClick={() => handleAutoMatch(selectedTx.id)}>
                      自动匹配
                    </Button>
                    <Button onClick={() => confirmIgnore(selectedTx.id)}>
                      忽略（非回款）
                    </Button>
                  </>
                )}
                {selectedTx.matchStatus === "AUTO_MATCHED" && isFinance && (
                  <Button
                    type="primary"
                    disabled={!selectedTx.payment}
                    onClick={() => {
                      if (selectedTx.payment) void handleConfirmMatch(selectedTx.id, selectedTx.payment.id);
                    }}
                  >
                    确认匹配
                  </Button>
                )}
                {(selectedTx.matchStatus === "AUTO_MATCHED" || selectedTx.matchStatus === "MANUAL_MATCHED" || selectedTx.matchStatus === "CONFIRMED_MATCHED") && isFinance && (
                  <Button danger onClick={() => confirmUnmatch(selectedTx.id, selectedTx.matchStatus)}>
                    取消匹配
                  </Button>
                )}
                {selectedTx.matchStatus === "IGNORED" && isFinance && (
                  <Button onClick={() => confirmUnmatch(selectedTx.id, selectedTx.matchStatus)}>
                    恢复为待匹配
                  </Button>
                )}
              </Space>
            </div>
          </div>
        )}
      </Drawer>

      {/* 导入 Modal */}
      <Modal
        title="导入银行流水"
        open={importModalOpen}
        onOk={handleImport}
        onCancel={() => { if (!importing) setImportModalOpen(false); }}
        width={isMobile ? "100%" : 640}
        okText="导入"
        cancelText="取消"
        confirmLoading={importing}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <span style={{ fontSize: 12, color: "var(--qt-text-muted)" }}>支持上传文件或直接粘贴表格；CSV 自动识别 UTF-8/GBK；部分失败时可修正后直接重试</span>
          <Space size={8}>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              disabled={importing}
              onClick={() => {
                void downloadExcel("/api/reconciliation/import-template", "银行流水导入模板.xlsx").catch((e) => {
                  message.error(e instanceof Error ? e.message : "模板下载失败");
                });
              }}
            >
              下载导入模板
            </Button>
            <Button
              type="link"
              size="small"
              disabled={importing}
              onClick={() => { setImportText(""); setImportFileList([]); setImportResult(null); }}
            >
              清空内容
            </Button>
          </Space>
        </div>
        <div style={{ marginBottom: 8 }}>
          <Input
            maxLength={100}
            allowClear
            value={importAccountNo}
            onChange={(e) => setImportAccountNo(e.target.value)}
            placeholder="本方银行账号（选填；多账号合并导入建议填写或文件含「本方账号」列，用于去重）"
          />
        </div>
        <Upload.Dragger
          accept=".xlsx,.csv,.txt"
          maxCount={1}
          fileList={importFileList}
          beforeUpload={() => false}
          onChange={({ fileList }) => { setImportFileList(fileList.slice(-1)); setImportResult(null); }}
        >
          <p className="ant-upload-drag-icon"><InboxOutlined /></p>
          <p className="ant-upload-text">点击或拖拽上传银行导出的流水文件</p>
          <p className="ant-upload-hint">支持 .xlsx / .csv / .txt，第一行为表头（流水号、交易日期、金额、借贷方向、对方户名等），单次最多 5000 行</p>
        </Upload.Dragger>
        <div style={{ margin: "12px 0 8px", color: "#999", fontSize: 12 }}>
          也可以直接从 Excel 复制表格粘贴到下面（含表头）, 或粘贴 JSON 数组；上传文件时本框内容会被忽略
        </div>
        <Input.TextArea
          rows={8}
          value={importText}
          onChange={(e) => { setImportText(e.target.value); setImportResult(null); }}
          placeholder={"流水号\t交易日期\t金额\t对方户名\t摘要\n20260820001\t2026-08-20\t50000.00\t杭州某某科技有限公司\t合同款"}
        />

        {importResult && (
          <div style={{ marginTop: 16 }}>
            <Alert
              type={importResult.failed > 0 ? "warning" : "info"}
              showIcon
              title={`本次结果：新增 ${importResult.success} 条，跳过重复 ${importResult.skipped} 条，失败 ${importResult.failed} 条`}
              description={
                <div>
                  <div>导入批次号：{importResult.batchId}</div>
                  <div style={{ marginTop: 4 }}>
                    {importResult.failed > 0
                      ? "弹窗与输入内容已保留。已成功导入或原本就存在的流水，重新导入时会自动跳过，请修正失败行后再次点击导入。"
                      : "重复流水已自动跳过，无需额外处理；重新导入也不会重复入库。"}
                  </div>
                </div>
              }
            />
            {importIssueRows.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <Space wrap style={{ marginBottom: 8 }}>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={async () => {
                      const text = [
                        "行号\t类型\t原因",
                        ...buildImportIssuePreviewRows(importResult).map((r) => r.join("\t")),
                      ].join("\n");
                      const ok = await copyToClipboard(text);
                      if (ok) message.success("失败与跳过明细已全部复制");
                      else message.warning("自动复制失败，请使用下载按钮导出明细");
                    }}
                  >
                    复制失败与跳过明细
                  </Button>
                  <Button
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={() => downloadCsv(
                      `对账导入明细_${new Date().toISOString().slice(0, 10)}.csv`,
                      ["行号", "类型", "原因"],
                      buildImportIssuePreviewRows(importResult)
                    )}
                  >
                    下载完整明细 CSV
                  </Button>
                </Space>
                <div style={{ maxHeight: 220, overflow: "auto", padding: 8, background: "var(--qt-bg-subtle, #fafafa)", borderRadius: 6, fontSize: 12 }}>
                  {importIssueRows.slice(0, 100).map((r, i) => (
                    <div key={`${r.type}-${r.row}-${i}`} style={{ padding: "2px 0" }}>
                      <Tag color={r.type === "失败" ? "red" : "default"} style={{ marginRight: 6 }}>{r.type}</Tag>
                      <span>第 {r.row} 行：{r.reason}</span>
                    </div>
                  ))}
                  {importIssueRows.length > 100 && (
                    <div style={{ color: "var(--qt-text-muted)", marginTop: 4 }}>
                      共 {importIssueRows.length} 条失败/跳过记录，此处预览前 100 条，完整列表请复制或下载 CSV。
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* 差异处理 Drawer */}
      <Drawer
        title="对账差异处理"
        open={discrepancyDrawerOpen}
        onClose={() => setDiscrepancyDrawerOpen(false)}
        width={isMobile ? "100%" : 640}
      >
        <DiscrepancyList onResolved={reloadAll} />
      </Drawer>
    </Page>
  );
}

// 差异列表子组件
function DiscrepancyList({ onResolved }: { onResolved: () => void }) {
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const [resolveTarget, setResolveTarget] = useState<string | null>(null);
  const [resolution, setResolution] = useState("");
  const [resolving, setResolving] = useState(false);
  const [statusFilter, setStatusFilter] = useState("OPEN");
  const [severityFilter, setSeverityFilter] = useState<string>();
  const [page, setPage] = useState(1);

  const isFinance = session?.user?.roleCode === "FINANCE" || session?.user?.roleCode === "ADMIN";
  const canResolve = isFinance && hasPermissionInList(session?.user?.permissions, RESOURCE.RECONCILIATION, ACTION.UPDATE);

  const { data, total, loading, error, reload } = useListRequest<DiscrepancyItem>(
    "/api/reconciliation/discrepancies",
    {
      page,
      pageSize: 20,
      extra: () => ({
        ...(statusFilter !== "ALL" ? { status: statusFilter } : {}),
        ...(severityFilter ? { severity: severityFilter } : {}),
      }),
      deps: [statusFilter, severityFilter],
    }
  );

  const handleResolve = async () => {
    if (!resolveTarget) return;
    if (!resolution.trim()) {
      message.warning("请填写处理结果说明");
      return;
    }
    setResolving(true);
    try {
      const res = await fetch(`/api/reconciliation/discrepancies/${resolveTarget}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ resolution: resolution.trim() }),
      });
      const j = await res.json();
      if (j.code === 0) {
        message.success("已标记处理");
        setResolveTarget(null);
        setResolution("");
        reload();
        onResolved();
      } else {
        message.error(j.message);
      }
    } catch (e) {
      message.error("处理失败: " + (e as Error).message);
    } finally {
      setResolving(false);
    }
  };

  return (
    <div>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          value={statusFilter}
          style={{ width: 120 }}
          onChange={(v) => { setStatusFilter(v); setPage(1); }}
          options={[
            { value: "OPEN", label: "待处理" },
            { value: "RESOLVED", label: "已处理" },
            { value: "ALL", label: "全部状态" },
          ]}
        />
        <Select
          allowClear
          placeholder="全部严重度"
          value={severityFilter}
          style={{ width: 130 }}
          onChange={(v) => { setSeverityFilter(v); setPage(1); }}
          options={[
            { value: "CRITICAL", label: "严重" },
            { value: "HIGH", label: "高" },
            { value: "MEDIUM", label: "中" },
            { value: "LOW", label: "低" },
          ]}
        />
        <span style={{ fontSize: 12, color: "var(--qt-text-muted)" }}>共 {total} 条</span>
      </Space>
      {error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          title={`差异列表加载失败：${error}`}
          action={<Button size="small" onClick={reload}>重试</Button>}
        />
      )}
      <List
        loading={loading}
        dataSource={data}
        locale={{ emptyText: statusFilter === "OPEN" ? "暂无待处理差异" : "暂无差异记录" }}
        renderItem={(item) => (
          <List.Item
            actions={
              item.status === "OPEN" && canResolve
                ? [
                    <Button key="resolve" type="primary" size="small" onClick={() => { setResolveTarget(item.id); setResolution(""); }}>
                      标记处理
                    </Button>,
                  ]
                : []
            }
          >
            <List.Item.Meta
              title={
                <Space>
                  <Tag color={SEVERITY_MAP[item.severity]?.color}>{SEVERITY_MAP[item.severity]?.label}</Tag>
                  <span>{DISCREPANCY_TYPE_MAP[item.type] ?? item.type}</span>
                  {item.status !== "OPEN" && <Tag color="success">已处理</Tag>}
                </Space>
              }
              description={
                <div>
                  <div>{item.description}</div>
                  {item.expectedAmount && item.actualAmount && (
                    <div style={{ fontSize: 12, color: "#999", marginTop: 4 }}>
                      期望: {formatCurrency(item.expectedAmount)} | 实际: {formatCurrency(item.actualAmount)} | 差额: {formatCurrency(item.difference ?? 0)}
                    </div>
                  )}
                  <Space size={12} wrap style={{ fontSize: 12, marginTop: 4 }}>
                    {item.paymentId && <Link href={`/payments/${item.paymentId}`}>查看关联回款</Link>}
                    {item.bankTransactionId && <Link href={`/payments/reconciliation?txId=${item.bankTransactionId}`}>查看银行流水</Link>}
                  </Space>
                  {item.status !== "OPEN" && item.resolution && (
                    <div style={{ fontSize: 12, marginTop: 4 }}>处理说明：{item.resolution}</div>
                  )}
                  <div style={{ fontSize: 12, color: "#999" }}>{formatDateTime(item.createdAt)}</div>
                </div>
              }
            />
          </List.Item>
        )}
      />
      {total > 20 && (
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
          <Pagination
            size="small"
            current={page}
            pageSize={20}
            total={total}
            onChange={(p) => setPage(p)}
            showSizeChanger={false}
          />
        </div>
      )}
      <Modal
        title="标记差异已处理"
        open={resolveTarget != null}
        onOk={handleResolve}
        onCancel={() => setResolveTarget(null)}
        okText="确认"
        cancelText="取消"
        confirmLoading={resolving}
      >
        <Input.TextArea
          rows={3}
          placeholder="处理结果说明（必填）..."
          value={resolution}
          onChange={(e) => setResolution(e.target.value)}
        />
      </Modal>
    </div>
  );
}
