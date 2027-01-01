
"use client";
import { ProCard, ProDescriptions } from "@ant-design/pro-components";
import { Alert, App, Button, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Table, Tag } from "antd";
import { DeleteOutlined, EditOutlined, FilePdfOutlined, PlusOutlined } from "@ant-design/icons";
import { useParams} from "next/navigation";
import Link from "next/link";
import { useGoBack } from "@/lib/client/navigation";
import type { Payment as PaymentEntity } from "@/lib/types/entities";
import useSWR, { useSWRConfig } from "swr";
import { useSession } from "next-auth/react";
import { useState } from "react";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DetailPageSkeleton } from "@/components/ui/detail-page-skeleton";
import { ErrorBox } from "@/components/ui/callout";
import { StatusTag } from "@/components/ui/status-tag";
import { useActionCall } from "@/lib/client/use-action-call";
import { openPrintWindow } from "@/lib/client/print-client";
import { useUserName } from "@/lib/client/user-lookup";
import { CurrencyCell, DateTimeCell } from "@/components/ui/table-cells";
import { METHOD_MAP, PAYMENT_METHOD_MAP, serviceTypeLabel } from "@/lib/shared/enum-maps";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { formatCurrency, formatDateTime } from "@/lib/shared/format";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { formatCents, isPositiveAllocationInvoiceAmount, parseMoneyCents, sumAllocationCents, validateAllocationDraftRows } from "@/lib/payment/allocation";

const BANK_MATCH_LABEL: Record<string, string> = {
  UNMATCHED: "待匹配",
  AUTO_MATCHED: "自动匹配待确认",
  CONFIRMED_MATCHED: "已确认匹配",
  MANUAL_MATCHED: "手工匹配",
  IGNORED: "已忽略",
};
type BankRow = NonNullable<PaymentEntity["bankTransactions"]>[number];
type DraftAllocRow = { key: string; invoiceId?: string; amount?: number | null };
type AllocOption = { value: string; label: string };
const formatCentsCurrency = (cents: number) => `${cents < 0 ? "-" : ""}¥${formatCents(Math.abs(cents))}`;

const DESC_COL = { xs: 1, sm: 1, md: 2, lg: 2, xl: 3 } as const;

export default function PaymentDetailPage() {
  const params = useParams();
  const id = String(params.id);
  // router not used after goBack migration
  const goBack = useGoBack("/payments");
  const { isMobile: _isMobile } = useResponsive();
  const { data: session } = useSession();
  const { data, isLoading, error, mutate } = useSWR<PaymentEntity>(`/api/payments/${id}`);
  const payment = data;
  const { message } = App.useApp();
  type ModalKind = "confirm" | "return" | "refund" | null;
  type ModalValues = {
    bankRefNo?: string;
    receivedAt?: dayjs.Dayjs;
    method?: string;
    reason?: string;
  };
  const [modalKind, setModalKind] = useState<ModalKind>(null);
  const [submittingAction, setSubmittingAction] = useState(false);
  const [actionForm] = Form.useForm<ModalValues>();
  const { mutate: globalMutate } = useSWRConfig();
  const [allocOpen, setAllocOpen] = useState(false);
  const [allocRows, setAllocRows] = useState<DraftAllocRow[]>([]);
  const [allocSaving, setAllocSaving] = useState(false);
  const [allocError, setAllocError] = useState<string | null>(null);
  const [allocInvoiceOpts, setAllocInvoiceOpts] = useState<AllocOption[]>([]);
  const [allocOptionsLoading, setAllocOptionsLoading] = useState(false);

  const { run } = useActionCall({ baseUrl: `/api/payments/${id}`, reload: () => mutate() });
  // 后端存的是 userId,前端要展示姓名;查不到时 fallback 到原 id
  const recorderName = useUserName(payment?.recorderUserId ?? null, "—");
  const reconcileName = useUserName(payment?.reconcileUserId ?? null, "—");

  if (error) {
    return (
      <Page>
        <PageHeader back={goBack} title="回款详情" />
        <ErrorBox title="回款加载失败" action={<Button size="small" onClick={() => void mutate()}>重试</Button>}>
          {(error as Error).message}
        </ErrorBox>
      </Page>
    );
  }
  if (isLoading || !payment) {
    return (
      <Page>
        <PageHeader back={goBack} title="回款详情" />
        <DetailPageSkeleton />
      </Page>
    );
  }
  const roleCode = session?.user?.roleCode;
  const userId = session?.user?.id;
  const isFinance = roleCode === "FINANCE" || roleCode === "ADMIN";
  const status = payment.status;
  const permissions = session?.user?.permissions ?? [];
  const canPayUpdate = isFinance && hasPermissionInList(permissions, RESOURCE.PAYMENT, ACTION.UPDATE);
  const canPayExport = hasPermissionInList(permissions, RESOURCE.PAYMENT, ACTION.EXPORT);
  const canPayCreate = hasPermissionInList(permissions, RESOURCE.PAYMENT, ACTION.CREATE);
  const canCancel = status === "PLANNED" && canPayCreate && (payment.recorderUserId === userId || roleCode === "ADMIN" || roleCode === "FINANCE");
  const originLabel = payment.origin === "SYSTEM_INVOICE_PLAN" ? "开票自动计划" : payment.origin === "FORCE_BACKFILL" ? "补录确认" : "手工登记";
  const bankRows = payment.bankTransactions ?? [];

  const isPaidStatus = status === "CONFIRMED" || status === "RECONCILED";
  const canEditAllocations = isPaidStatus && canPayUpdate;
  const rawAllocations = payment.allocations ?? [];
  const displayAllocRows = rawAllocations.length > 0
    ? rawAllocations.map((r) => ({
        id: r.id,
        invoiceId: r.invoiceId,
        label: r.invoice ? (r.invoice.invoiceNo || r.invoice.applicationNo) : r.invoiceId,
        amount: r.amount,
        mode: "分摊记录",
      }))
    : payment.invoiceId
      ? [{
          id: "default-invoice",
          invoiceId: payment.invoiceId,
          label: payment.invoice ? (payment.invoice.invoiceNo || payment.invoice.applicationNo) : (payment.invoiceNo || payment.invoiceId),
          amount: payment.amount,
          mode: "默认整笔挂票",
        }]
      : [];
  const displayTotalCents = sumAllocationCents(displayAllocRows.map((r) => r.amount));
  const paymentCents = parseMoneyCents(payment.amount) ?? 0;
  const displayUnallocatedCents = paymentCents - displayTotalCents;
  const draftValidation = validateAllocationDraftRows(
    allocRows.map((r) => ({ invoiceId: r.invoiceId, amount: r.amount ?? null })),
    payment.amount,
  );

  const loadAllocInvoiceOptions = async (contractId: string) => {
    setAllocOptionsLoading(true);
    try {
      const collected: Array<{ id: string; invoiceNo: string | null; applicationNo: string; amount: string | number; status: string }> = [];
      let page = 1;
      let total = 0;
      while (page <= 10) {
        const qs = new URLSearchParams({ page: String(page), pageSize: "100", status: "ISSUED", contractId });
        const r = await fetch(`/api/invoices?${qs}`, { credentials: "include" });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.code !== 0) throw new Error(j.message || "加载合同发票列表失败");
        const batch = (j.data?.list ?? []) as typeof collected;
        total = Number(j.data?.total ?? 0);
        collected.push(...batch);
        if (batch.length === 0 || collected.length >= total || collected.length >= 1000) break;
        page += 1;
      }
      const map = new Map<string, AllocOption>();
      for (const inv of collected) {
        if (!isPositiveAllocationInvoiceAmount(inv.amount)) continue;
        map.set(inv.id, { value: inv.id, label: `${inv.invoiceNo || inv.applicationNo} · ${inv.status} · ${formatCurrency(inv.amount)}` });
      }
      for (const r of payment.allocations ?? []) {
        if (r.invoice && isPositiveAllocationInvoiceAmount(r.invoice.amount) && !map.has(r.invoiceId)) {
          map.set(r.invoiceId, { value: r.invoiceId, label: `${r.invoice.invoiceNo || r.invoice.applicationNo} · ${r.invoice.status}` });
        }
      }
      setAllocInvoiceOpts([...map.values()]);
    } catch (e) {
      setAllocError(e instanceof Error ? e.message : "加载合同发票列表失败");
    } finally {
      setAllocOptionsLoading(false);
    }
  };

  const openAllocModal = () => {
    setAllocError(null);
    if (rawAllocations.length > 0) {
      setAllocRows(rawAllocations.map((r) => ({ key: r.id, invoiceId: r.invoiceId, amount: Number(r.amount) })));
    } else if (payment.invoiceId) {
      setAllocRows([{ key: `single-${payment.invoiceId}`, invoiceId: payment.invoiceId, amount: Number(payment.amount) }]);
    } else {
      setAllocRows([]);
    }
    setAllocOpen(true);
    void loadAllocInvoiceOptions(payment.contractId);
  };

  const saveAllocations = async () => {
    if (allocSaving || !draftValidation.valid) {
      if (draftValidation.reasons.length) setAllocError(draftValidation.reasons.join("；"));
      return;
    }
    setAllocSaving(true);
    setAllocError(null);
    try {
      const r = await fetch(`/api/payments/${id}/allocations`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          allocations: allocRows.map((row) => ({ invoiceId: row.invoiceId, amount: String(row.amount) })),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.code !== 0) throw new Error(j.message || "保存发票分摊失败");
    } catch (e) {
      setAllocError(e instanceof Error ? e.message : "保存发票分摊失败，请重试");
      setAllocSaving(false);
      return;
    }
    message.success("发票分摊已保存");
    setAllocOpen(false);
    setAllocSaving(false);
    // 服务端已提交成功；缓存刷新失败不能把已落库资金操作误报为保存失败。
    await Promise.allSettled([
      mutate(),
      globalMutate(
        (key: unknown) => typeof key === "string" && (key.startsWith("/api/invoices") || key.startsWith("/api/contracts")),
        undefined,
        { revalidate: true },
      ),
    ]);
  };

  const openActionModal = (kind: Exclude<ModalKind, null>) => {
    setModalKind(kind);
  };

  const closeActionModal = () => {
    if (submittingAction) return;
    setModalKind(null);
    actionForm.resetFields();
  };

  const handleModalFinish = async (values: ModalValues) => {
    if (!modalKind || submittingAction) return;
    setSubmittingAction(true);
    try {
      const payload =
        modalKind === "confirm"
          ? {
              bankRefNo: (values.bankRefNo ?? "").trim(),
              receivedAt: values.receivedAt ? values.receivedAt.toISOString() : undefined,
              method: values.method || undefined
            }
          : { reason: (values.reason ?? "").trim() };
      const okFlag = await run(modalKind, payload);
      if (okFlag) {
        setModalKind(null);
        actionForm.resetFields();
      }
    } catch (e) {
      message.error(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setSubmittingAction(false);
    }
  };

  const modalTitle =
    modalKind === "confirm" ? "确认回款（财务）？" : modalKind === "return" ? "确认退回重录（财务）？" : "确认退款（财务）？";

  return (
    <Page>
      <PageHeader
        back={goBack}
        title={`回款 ${payment.paymentNo}`}
        subtitle={`到账日：${payment.receivedAt ? formatDateTime(payment.receivedAt) : "—"}`}
        meta={
          <Space size={6}>
            <StatusTag status={payment.status} domain="payment" />
            {payment.origin === "SYSTEM_INVOICE_PLAN" && <Tag>系统预建计划</Tag>}
          </Space>
        }
        actions={
          <Space wrap>
            {canPayExport && <Button key="pdf" icon={<FilePdfOutlined />} onClick={() => openPrintWindow(`/api/payments/${id}/pdf`)}>导出 PDF</Button>}
            {status === "PLANNED" && canPayUpdate && <Button type="primary" onClick={() => openActionModal("confirm")}>财务确认</Button>}
            {status === "CONFIRMED" && canPayUpdate && (
              <>
                <Button onClick={() => run("reconcile")}>对账</Button>
                <Button onClick={() => openActionModal("return")}>退回重录</Button>
                <Button danger onClick={() => openActionModal("refund")}>退款</Button>
              </>
            )}
            {canCancel && <Button danger onClick={() => run("cancel")}>取消</Button>}
          </Space>
        }
      />
      <ProCard>
        <ProDescriptions column={DESC_COL} dataSource={payment} columns={[
          { title: "回款号", dataIndex: "paymentNo" },
          { title: "记录来源", dataIndex: "origin", render: () => originLabel },
          { title: "金额", dataIndex: "amount", render: (v) => <CurrencyCell value={v as string} /> },
          { title: "方式", dataIndex: "method", render: (v) => METHOD_MAP[v as string] ?? v },
          { title: "到账日", dataIndex: "receivedAt", render: (v) => <DateTimeCell value={v as string} /> },
          { title: "银行流水号", dataIndex: "bankRefNo" },
          { title: "收款行", dataIndex: "bankName" },
          { title: "登记人", dataIndex: "recorderUserId", render: () => recorderName },
          { title: "对账人", dataIndex: "reconcileUserId", render: () => reconcileName },
          { title: "对账时间", dataIndex: "reconciledAt", render: (v) => <DateTimeCell value={v as string} /> },
          { title: "备注", dataIndex: "remark" }
        ]} />
      </ProCard>
      {bankRows.length > 0 && (
        <>
          <PageHeader level="section" title="关联银行流水" />
          <ProCard>
            <Table<BankRow>
              rowKey="id"
              size="small"
              dataSource={bankRows}
              pagination={false}
              scroll={{ x: "max-content" }}
              columns={[
                { title: "银行流水号", dataIndex: "bankRefNo", width: 200, render: (v: string, r) => <Link href={`/payments/reconciliation?txId=${r.id}`}>{v}</Link> },
                { title: "流水金额", dataIndex: "amount", width: 130, align: "right" as const, render: (v: string) => <CurrencyCell value={v} /> },
                { title: "交易日期", dataIndex: "transactionDate", width: 170, render: (v: string) => <DateTimeCell value={v} /> },
                { title: "匹配状态", dataIndex: "matchStatus", width: 130, render: (v: string) => BANK_MATCH_LABEL[v] ?? v },
              ]}
            />
          </ProCard>
        </>
      )}
      {payment.invoice && (
        <>
          <PageHeader level="section" title="关联发票" />
          <ProCard>
            <ProDescriptions column={DESC_COL} dataSource={payment.invoice} columns={[
              { title: "发票号", dataIndex: "invoiceNo", render: (v, r) => v || r.applicationNo || "—" },
              { title: "金额", dataIndex: "amount", render: (v) => <CurrencyCell value={v as string} /> }
            ]} />
          </ProCard>
        </>
      )}
      {isPaidStatus && (
        <>
          <PageHeader
            level="section"
            title="发票分摊明细"
            actions={canEditAllocations ? (
              <Button size="small" icon={<EditOutlined />} onClick={openAllocModal}>编辑分摊</Button>
            ) : undefined}
          />
          <ProCard>
            <Table
              rowKey="id"
              size="small"
              dataSource={displayAllocRows}
              pagination={false}
              scroll={{ x: "max-content" }}
              locale={{ emptyText: "未分配到具体发票（合同实收仍包含整笔回款）" }}
              columns={[
                {
                  title: "发票号 / 申请单号",
                  dataIndex: "label",
                  render: (_, r) => <Link href={`/invoices/${r.invoiceId}`}>{r.label}</Link>,
                },
                { title: "计入方式", dataIndex: "mode", width: 140, render: (v: string) => <Tag color={v === "分摊记录" ? "blue" : "default"}>{v}</Tag> },
                { title: "本票计入金额", dataIndex: "amount", width: 170, align: "right" as const, render: (v: string) => <CurrencyCell value={v} /> },
              ]}
            />
            <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: "8px 24px" }}>
              <span>分摊合计：<strong>{formatCentsCurrency(displayTotalCents)}</strong></span>
              <span>回款金额：<strong>{formatCentsCurrency(paymentCents)}</strong></span>
              <span>未分配到发票余额：<strong>{formatCentsCurrency(displayUnallocatedCents)}</strong></span>
            </div>
            <div style={{ marginTop: 8, fontSize: 12, color: "var(--qt-text-muted)" }}>
              有分摊行时只按分摊行计入各发票实收；无分摊行且有挂票时按整笔默认回退。未分配余额计入合同实收但不计入任何单张发票。退款或退回重录会清空分摊并保留默认挂票，重新确认时按整笔默认挂票规则回退。
            </div>
          </ProCard>
        </>
      )}
      <PageHeader level="section" title="关联合同" />
      <ProCard>
        {payment.contract ? (
          <ProDescriptions column={DESC_COL} dataSource={payment.contract} columns={[
            { title: "合同号", dataIndex: "contractNo" },
            { title: "合同标题", dataIndex: "title" },
            { title: "客户", dataIndex: "customerName" },
            { title: "服务类型", dataIndex: "serviceType", render: (v: unknown) => serviceTypeLabel(v) },
            { title: "合同总额", dataIndex: "totalAmount", render: (v: unknown) => v ? <CurrencyCell value={v as string} /> : "—" },
            { title: "付款方式", dataIndex: "paymentMethod", render: (v: unknown) => PAYMENT_METHOD_MAP[v as string] ?? (v as string) ?? "—" },
            { title: "签订日", dataIndex: "signDate", render: (v: unknown) => v ? <DateTimeCell value={v as string} /> : "—" },
            { title: "合同状态", dataIndex: "status", render: (v: unknown) => v ? <StatusTag status={v as string} domain="contract" /> : "—" }
          ]} />
        ) : (
          <div style={{ color: "var(--qt-text-disabled)", padding: "12px 0" }}>—</div>
        )}
      </ProCard>
      <Modal
        title={modalTitle}
        open={modalKind !== null}
        onOk={() => actionForm.submit()}
        onCancel={closeActionModal}
        confirmLoading={submittingAction}
        cancelText="取消"
        mask={{ closable: !submittingAction }}
        destroyOnHidden
      >
        {modalKind === "refund" && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            title="退款会将该笔实收从合同/发票已回款口径扣除，请确认资金已实际退回客户。"
          />
        )}
        <Form<ModalValues>
          key={modalKind ?? "closed"}
          form={actionForm}
          layout="vertical"
          preserve={false}
          onFinish={handleModalFinish}
          initialValues={
            modalKind === "confirm"
              ? {
                  bankRefNo: payment.bankRefNo ?? "",
                  receivedAt: dayjs(),
                  method: payment.method ?? "BANK_TRANSFER"
                }
              : { reason: "" }
          }
        >
          {modalKind === "confirm" ? (
            <>
              <Form.Item
                name="bankRefNo"
                label="银行流水号"
                rules={[
                  { required: true, whitespace: true, message: "请输入银行流水号" },
                  { max: 50, message: "银行流水号不超过 50 个字符" }
                ]}
              >
                <Input autoFocus placeholder="请输入银行流水号" maxLength={50} />
              </Form.Item>
              <Form.Item name="receivedAt" label="实际到账日" rules={[{ required: true, message: "请选择实际到账日" }]}>
                <DatePicker
                  disabledDate={(d) => d.isAfter(dayjs(), "day")}
                  placeholder="到账日（默认今天）"
                  style={{ width: "100%" }}
                />
              </Form.Item>
              <Form.Item name="method" label="收款方式" rules={[{ required: true, message: "请选择收款方式" }]}>
                <Select options={Object.entries(METHOD_MAP).map(([value, label]) => ({ value, label }))} />
              </Form.Item>
            </>
          ) : (
            <Form.Item
              name="reason"
              label={modalKind === "return" ? "退回原因" : "退款原因"}
              rules={[
                { required: true, whitespace: true, message: modalKind === "return" ? "请填写退回原因" : "请填写退款原因" },
                { max: 500, message: "原因不超过 500 个字符" }
              ]}
            >
              <Input.TextArea
                rows={3}
                maxLength={500}
                placeholder={
                  modalKind === "return"
                  ? "请填写退回原因（如流水号/到账日/方式录错）。退回后金额不可改，金额错误请取消重登。"
                    : "请填写退款原因，将记入操作记录"
                }
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
      <Modal
        title="编辑发票分摊"
        open={allocOpen}
        width={700}
        onOk={() => void saveAllocations()}
        onCancel={() => { if (!allocSaving) setAllocOpen(false); }}
        okText="保存分摊"
        cancelText="取消"
        confirmLoading={allocSaving}
        okButtonProps={{ disabled: !draftValidation.valid || allocSaving }}
        mask={{ closable: !allocSaving }}
        destroyOnHidden
      >
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          <Alert
            type="info"
            showIcon
            title="同合同多票分摊规则"
            description="只能分给本合同下已开票（ISSUED）的发票；每行金额须大于 0 且最多两位小数，合计不能超过回款金额（容差 ¥0.01）。"
          />
          {allocRows.map((row, index) => {
            const otherSelected = new Set(allocRows.filter((r) => r.key !== row.key).map((r) => r.invoiceId).filter(Boolean));
            const options = allocInvoiceOpts.filter((opt) => !otherSelected.has(opt.value));
            return (
              <div key={row.key} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="选择本合同已开票发票"
                  aria-label={`第 ${index + 1} 行分摊发票`}
                  style={{ flex: "1 1 220px", minWidth: 0 }}
                  value={row.invoiceId}
                  options={options}
                  loading={allocOptionsLoading}
                  disabled={allocSaving}
                  onChange={(value: string) => setAllocRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, invoiceId: value } : r)))}
                />
                <InputNumber
                  min={0.01}
                  precision={2}
                  placeholder="分摊金额"
                  aria-label={`第 ${index + 1} 行分摊金额`}
                  style={{ width: 160 }}
                  value={row.amount}
                  disabled={allocSaving}
                  onChange={(value) => setAllocRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, amount: value } : r)))}
                />
                <Button
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  aria-label={`删除第 ${index + 1} 行分摊`}
                  disabled={allocSaving}
                  onClick={() => setAllocRows((prev) => prev.filter((r) => r.key !== row.key))}
                />
              </div>
            );
          })}
          <Space wrap>
            <Button
              icon={<PlusOutlined />}
              onClick={() => setAllocRows((prev) => [...prev, { key: `${Date.now()}-${prev.length}-${Math.random().toString(36).slice(2, 6)}`, invoiceId: undefined, amount: undefined }])}
              disabled={allocSaving || allocRows.length >= 100}
            >
              添加发票分摊行
            </Button>
            <Button type="link" onClick={() => setAllocRows([])} disabled={allocSaving}>清空分摊（不指定发票）</Button>
          </Space>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 20px", fontSize: 13 }}>
            <span>合计：<strong>{formatCentsCurrency(draftValidation.totalCents)}</strong></span>
            <span>回款金额：<strong>{formatCentsCurrency(draftValidation.paymentCents)}</strong></span>
            <span>未分配余额：<strong>{formatCentsCurrency(draftValidation.remainingCents)}</strong></span>
          </div>
          {allocRows.length === 0 ? (
            <Alert
              type="warning"
              showIcon
              title="将清空所有分摊并把关联发票置空"
              description="回款仍整笔计入合同实收，但不再分配到任何具体发票；受影响发票的系统预建计划会同步重算。"
            />
          ) : null}
          {!draftValidation.valid ? (
            <Alert type="error" showIcon title="当前分摊不可保存" description={draftValidation.reasons.join("；")} />
          ) : null}
          {allocError ? (
            <Alert type="error" showIcon title="保存未完成" description={allocError} />
          ) : null}
        </Space>
      </Modal>
    </Page>
  );
}
