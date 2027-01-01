"use client";
import { ProCard, ProDescriptions } from "@ant-design/pro-components";
import { Alert, Button, DatePicker, Input, List, Modal, Space, Table, Tag, App as AntdApp } from "antd";
import { EditOutlined, FilePdfOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { useState } from "react";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DetailPageSkeleton } from "@/components/ui/detail-page-skeleton";
import { ErrorBox } from "@/components/ui/callout";
import { StatusTag } from "@/components/ui/status-tag";
import { CurrencyCell, DateTimeCell, PercentCell } from "@/components/ui/table-cells";
import { useGoBack } from "@/lib/client/navigation";
import { useActionCall } from "@/lib/client/use-action-call";
import { openPrintWindow } from "@/lib/client/print-client";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { formatCurrency, formatDateTime } from "@/lib/shared/format";
import { INVOICE_TYPE_MAP, METHOD_MAP, TITLE_TYPE_MAP } from "@/lib/shared/enum-maps";
import { AttachmentList } from "@/components/file/attachment-list";
import { DunningSection } from "@/app/(app)/invoices/_components/dunning-section";
import type { AttachmentSnapshot, Invoice as InvoiceEntity } from "@/lib/types/entities";

const DESC_COL = { xs: 1, sm: 1, md: 2, lg: 2, xl: 3 } as const;

type ModalType = "issue" | "redFlush" | "reject" | "void" | null;
type RelatedPayment = NonNullable<InvoiceEntity["payments"]>[number];
type AuditLogRow = NonNullable<InvoiceEntity["auditLogs"]>[number];

export default function InvoiceDetailPage() {
  const params = useParams();
  const id = String(params.id);
  const goBack = useGoBack("/invoices");
  const router = useRouter();
  const { data: session } = useSession();
  const { message } = AntdApp.useApp();
  const { data: invoice, isLoading, error, mutate } = useSWR<InvoiceEntity>(`/api/invoices/${id}`);
  const [modalOpen, setModalOpen] = useState<ModalType>(null);
  const [reason, setReason] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [redInvoiceNo, setRedInvoiceNo] = useState("");
  const [actualIssueDate, setActualIssueDate] = useState<dayjs.Dayjs>(dayjs());
  const [acting, setActing] = useState(false);

  const { run } = useActionCall({ baseUrl: `/api/invoices/${id}`, reload: () => mutate() });

  const openModal = (type: NonNullable<ModalType>) => {
    setModalOpen(type);
    setReason("");
    setInvoiceNo(invoice?.invoiceNo ?? "");
    setRedInvoiceNo("");
    setActualIssueDate(dayjs());
  };
  const closeModal = () => { if (!acting) setModalOpen(null); };

  if (error) {
    return (
      <Page>
        <PageHeader back={goBack} title="开票详情" />
        <ErrorBox
          title="发票加载失败"
          action={<Button size="small" onClick={() => void mutate()}>重试</Button>}
        >
          {(error as Error).message}
        </ErrorBox>
      </Page>
    );
  }
  if (isLoading || !invoice) {
    return (
      <Page>
        <PageHeader back={goBack} title="开票详情" />
        <DetailPageSkeleton />
      </Page>
    );
  }

  const roleCode = session?.user?.roleCode ?? "";
  const me = session?.user?.id;
  const permissions = session?.user?.permissions ?? [];
  const status = invoice.status;
  const isFinance = roleCode === "FINANCE" || roleCode === "ADMIN";
  const isAdmin = roleCode === "ADMIN";
  const isRestricted = roleCode === "SALES" || roleCode === "EXPERT";
  const isMine = !isRestricted || invoice.contract?.ownerUserId === me;

  const canUpdate = hasPermissionInList(permissions, RESOURCE.INVOICE, ACTION.UPDATE);
  const canExport = hasPermissionInList(permissions, RESOURCE.INVOICE, ACTION.EXPORT);
  const canCreatePayment = hasPermissionInList(permissions, RESOURCE.PAYMENT, ACTION.CREATE);
  const canEditInvoice = canUpdate && (status === "DRAFT" || status === "REJECTED") && isMine;
  const canApplicantAction = canUpdate && isMine;
  const canFinanceAction = isFinance && canUpdate;
  const isRedFlushTicket = Number(invoice.amount) < 0;

  const linked = invoice.linkedInvoice ?? invoice.redFlushInverse;
  const paymentRows = invoice.payments ?? [];
  const auditRows = invoice.auditLogs ?? [];

  const runAction = async (action: string, body: Record<string, unknown> = {}) => {
    if (acting) return false;
    setActing(true);
    try {
      const ok = await run(action, body);
      if (ok) setModalOpen(null);
      return ok;
    } finally {
      setActing(false);
    }
  };

  const handleIssue = async () => {
    const no = invoiceNo.trim();
    const electronic = invoice.invoiceType === "VAT_ELECTRONIC" || invoice.invoiceType === "ELEC_NORMAL";
    if (!no || (electronic && !/^\d{20}$/.test(no)) || no.length > 50) {
      message.warning(electronic ? "电子发票号必须为 20 位数字" : "请填写有效的正式发票号");
      return;
    }
    await runAction("issue", { invoiceNo: no, actualIssueDate: actualIssueDate.toISOString() });
  };
  const handleReasonAction = async (action: "reject" | "void" | "red-flush") => {
    if (!reason.trim()) {
      message.warning("请填写原因");
      return;
    }
    // 红冲可选红字发票号: 非空才传 (trim), 留空由系统按 RED-<申请单号>-<时间戳> 生成
    const redNo = redInvoiceNo.trim();
    await runAction(action, {
      reason: reason.trim(),
      ...(action === "red-flush" && redNo ? { redInvoiceNo: redNo } : {})
    });
  };

  const paymentColumns = [
    {
      title: "回款单号",
      dataIndex: "paymentNo",
      width: 210,
      render: (_: unknown, r: RelatedPayment) => <Link href={`/payments/${r.id}`}>{r.paymentNo}</Link>,
    },
    {
      title: "计入本票金额",
      dataIndex: "allocatedAmount",
      width: 170,
      align: "right" as const,
      render: (_: unknown, r: RelatedPayment) => {
        const share = r.allocatedAmount ?? Number(r.amount);
        const full = r.paymentAmount ?? Number(r.amount);
        return (
          <div>
            <CurrencyCell value={share} />
            {Math.abs(full - share) > 0.004 ? (
              <div style={{ fontSize: 12, color: "var(--qt-text-muted)" }}>整笔 {formatCurrency(full)}</div>
            ) : null}
          </div>
        );
      },
    },
    { title: "方式", dataIndex: "method", width: 110, render: (v: string) => METHOD_MAP[v] ?? v },
    { title: "到账日", dataIndex: "receivedAt", width: 170, render: (v: string) => <DateTimeCell value={v} /> },
    { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <StatusTag status={v} domain="payment" /> },
  ];

  return (
    <Page>
      <PageHeader
        back={goBack}
        title={`${invoice.customerName} · ${invoice.invoiceNo || invoice.applicationNo}`}
        subtitle={`发票类型：${INVOICE_TYPE_MAP[invoice.invoiceType] ?? invoice.invoiceType}`}
        meta={<StatusTag status={status} domain="invoice" />}
        actions={
          <Space wrap>
            {canExport && (
              <Button key="pdf" icon={<FilePdfOutlined />} onClick={() => openPrintWindow(`/api/invoices/${id}/pdf`)}>导出 PDF</Button>
            )}
            {status === "ISSUED" && !isRedFlushTicket && canCreatePayment && isMine && (
              <Button key="payment" onClick={() => router.push(`/payments/new?contractId=${invoice.contractId}&invoiceId=${id}`)}>
                登记回款
              </Button>
            )}
            {canEditInvoice && (
              <Button key="edit" icon={<EditOutlined />} onClick={() => router.push(`/invoices/${id}/edit`)}>编辑</Button>
            )}
            {status === "DRAFT" && canApplicantAction && (
              <Button type="primary" loading={acting} onClick={() => void runAction("submit")}>提交</Button>
            )}
            {status === "PENDING_FINANCE" && canApplicantAction && (
              <Button loading={acting} onClick={() => void runAction("withdraw")}>撤回</Button>
            )}
            {status === "REJECTED" && canApplicantAction && (
              <Button type="primary" loading={acting} onClick={() => void runAction("resubmit")}>重新提交</Button>
            )}
            {status === "PENDING_FINANCE" && canFinanceAction && (
              <>
                <Button danger onClick={() => openModal("reject")}>驳回</Button>
                <Button type="primary" onClick={() => openModal("issue")}>开票</Button>
              </>
            )}
            {status === "ISSUED" && canFinanceAction && !isRedFlushTicket && (
              <>
                <Button onClick={() => openModal("void")}>作废(开票后24小时内)</Button>
                <Button danger onClick={() => openModal("redFlush")}>红冲</Button>
              </>
            )}
          </Space>
        }
      />

      {status === "REJECTED" && invoice.reviewComment && (
        <Alert
          style={{ marginBottom: 16 }}
          type="error"
          showIcon
          title="发票已被驳回"
          description={`驳回原因：${invoice.reviewComment}`}
        />
      )}
      {linked && (
        <Alert
          style={{ marginBottom: 16 }}
          type="info"
          showIcon
          title="红冲关联发票"
          description={
            <Space wrap>
              <span>关联票号：</span>
              <Link href={`/invoices/${linked.id}`}>{linked.invoiceNo || linked.applicationNo}</Link>
              <CurrencyCell value={linked.amount} />
              <StatusTag status={linked.status} domain="invoice" />
            </Space>
          }
        />
      )}

      <ProCard>
        <ProDescriptions<InvoiceEntity> column={DESC_COL} dataSource={invoice} columns={[
          { title: "申请单号", dataIndex: "applicationNo" },
          { title: "正式发票号", dataIndex: "invoiceNo", render: (v) => v || "待开具" },
          { title: "客户", dataIndex: "customerName" },
          { title: "合同编号", dataIndex: "contractNo", render: (v, r) => <Link href={`/contracts/${r.contractId}`}>{String(v || r.contractId)}</Link> },
          { title: "发票类型", dataIndex: "invoiceType", render: (v) => INVOICE_TYPE_MAP[v as string] ?? v },
          { title: "含税金额", dataIndex: "amount", render: (v) => <CurrencyCell value={v as string} /> },
          { title: "税额", dataIndex: "taxAmount", render: (v) => <CurrencyCell value={v as string} /> },
          { title: "不含税金额", dataIndex: "amountExcludingTax", render: (v) => <CurrencyCell value={v as string} /> },
          { title: "税率", dataIndex: "taxRate", render: (v) => <PercentCell value={v as string} /> },
          { title: "已确认回款", dataIndex: "confirmedPaidAmount", render: (v) => <CurrencyCell value={Number(v ?? 0).toFixed(2)} /> },
          { title: "未收余额", dataIndex: "unpaidAmount", render: (v) => <CurrencyCell value={Number(v ?? 0).toFixed(2)} /> },
          { title: "申请日", dataIndex: "applyDate", render: (v) => <DateTimeCell value={v as string} /> },
          { title: "实际开票时间", dataIndex: "actualIssueDate", render: (v) => <DateTimeCell value={v as string} /> },
          { title: "到期日", dataIndex: "dueDate", render: (v) => <DateTimeCell value={v as string | null} /> },
          { title: "抬头类型", dataIndex: "titleType", render: (v) => TITLE_TYPE_MAP[v as string] ?? v },
          { title: "抬头名称", dataIndex: "titleName" },
          { title: "税号", dataIndex: "taxNo", render: (v) => v || "—" },
          { title: "开户行", dataIndex: "bankName", render: (v) => v || "—" },
          { title: "银行账号", dataIndex: "bankAccount", render: (v) => v || "—" },
          { title: "地址", dataIndex: "address", render: (v) => v || "—" },
          { title: "电话", dataIndex: "phone", render: (v) => v || "—" },
          { title: "审核/处理意见", dataIndex: "reviewComment", render: (v) => v || "—" },
          { title: "备注", dataIndex: "remark", render: (v) => v || "—" },
        ]} />
      </ProCard>

      <PageHeader level="section" title={`关联回款 (${paymentRows.length})`} />
      <ProCard>
        <Table<RelatedPayment>
          rowKey="id"
          size="small"
          columns={paymentColumns}
          dataSource={paymentRows}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: "max-content" }}
          locale={{ emptyText: "暂无关联回款" }}
        />
        <div style={{ marginTop: 8, fontSize: 12, color: "var(--qt-text-muted)" }}>
          关联回款按「计入本票金额」展示（多票分摊回款只显示分摊到本票的金额，并在下方小字标注整笔回款额）；已确认回款与未收余额仅统计「已确认 / 已对账」有效分摊实收，「计划中」不计入实收。
        </div>
      </ProCard>

      <DunningSection invoiceId={id} contractOwnerId={invoice.contract?.ownerUserId ?? null} />

      <PageHeader level="section" title="发票处理记录" />
      <ProCard>
        {auditRows.length > 0 ? (
          <List<AuditLogRow>
            size="small"
            dataSource={auditRows}
            renderItem={(row) => (
              <List.Item>
                <Space direction="vertical" size={2} style={{ width: "100%" }}>
                  <Space wrap>
                    <Tag>{row.action}</Tag>
                    <span>{row.actorName || row.actorId}</span>
                    <span style={{ color: "var(--qt-text-muted)", fontSize: 12 }}>{formatDateTime(row.at)}</span>
                  </Space>
                  {row.comment && <span style={{ fontSize: 13 }}>{row.comment}</span>}
                </Space>
              </List.Item>
            )}
          />
        ) : (
          <span style={{ color: "var(--qt-text-muted)" }}>暂无专用发票审计记录，状态迁移记录见系统审计日志。</span>
        )}
      </ProCard>

      <PageHeader level="section" title="附件" />
      <ProCard>
        <AttachmentList
          items={(invoice.attachments ?? []).map((a: AttachmentSnapshot) => ({
            id: a.id,
            name: a.name,
            mimeType: a.mimeType,
            size: a.size,
            legacyUrl: typeof a.url === "string" ? a.url : undefined,
          }))}
          emptyText="暂无附件"
          allowDelete={isAdmin || (!!me && (invoice.applicantUserId === me || invoice.contract?.ownerUserId === me))}
          onDeleted={() => void mutate()}
        />
      </ProCard>

      <Modal
        title="确认开票（财务操作）"
        open={modalOpen === "issue"}
        onOk={() => void handleIssue()}
        onCancel={closeModal}
        confirmLoading={acting}
        destroyOnHidden
      >
        <div style={{ marginBottom: 6 }}>
          {invoice.invoiceType === "VAT_ELECTRONIC" || invoice.invoiceType === "ELEC_NORMAL"
            ? "请填写正式发票号（电子发票为 20 位数字）："
            : "请填写正式发票号："}
        </div>
        <Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="如：01100210031112345678" maxLength={50} />
        <div style={{ marginTop: 12, marginBottom: 6 }}>实际开票时间（24 小时作废窗口按此精确时间计算）：</div>
        <DatePicker
          value={actualIssueDate}
          onChange={(d) => { if (d) setActualIssueDate(d); }}
          showTime={{ format: "HH:mm" }}
          format="YYYY-MM-DD HH:mm"
          disabledDate={(d) => d.isAfter(dayjs(), "day")}
          allowClear={false}
          style={{ width: "100%" }}
        />
      </Modal>
      <Modal
        title="确认红冲发票？"
        open={modalOpen === "redFlush"}
        onOk={() => void handleReasonAction("red-flush")}
        onCancel={closeModal}
        okButtonProps={{ danger: true, loading: acting }}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="红冲将生成等额负数抵减发票并取消未确认计划；不会自动把已收款改为退款，如需退款请到对应回款单操作。"
        />
        <div style={{ marginBottom: 6 }}>红字发票号（选填，留空由系统自动生成）：</div>
        <Input
          value={redInvoiceNo}
          onChange={(e) => setRedInvoiceNo(e.target.value)}
          placeholder="留空自动生成 RED-<申请单号>-<时间戳>"
          maxLength={50}
          style={{ marginBottom: 12 }}
        />
        <Input.TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="请填写红冲原因（必填）" maxLength={500} />
      </Modal>
      <Modal
        title="确认驳回该开票？"
        open={modalOpen === "reject"}
        onOk={() => void handleReasonAction("reject")}
        onCancel={closeModal}
        confirmLoading={acting}
        destroyOnHidden
      >
        <Input.TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="请填写驳回原因（必填，申请人可见）" maxLength={500} />
      </Modal>
      <Modal
        title="确认作废该发票？（开票后 24 小时内）"
        open={modalOpen === "void"}
        onOk={() => void handleReasonAction("void")}
        onCancel={closeModal}
        okButtonProps={{ danger: true, loading: acting }}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="作废会释放开票占额并取消未确认计划；不会自动把已收款改为退款，已收资金保持原记录。"
        />
        <Input.TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="请填写作废原因（必填）" maxLength={500} />
      </Modal>
    </Page>
  );
}
