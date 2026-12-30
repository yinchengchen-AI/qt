
"use client";
import { ProCard, ProDescriptions } from "@ant-design/pro-components";
import { App, Button, DatePicker, Form, Input, Modal, Select, Space } from "antd";
import { FilePdfOutlined } from "@ant-design/icons";
import { useParams} from "next/navigation";
import { useGoBack } from "@/lib/client/navigation";
import type { Payment as PaymentEntity } from "@/lib/types/entities";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { useState } from "react";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DetailPageSkeleton } from "@/components/ui/detail-page-skeleton";
import { StatusTag } from "@/components/ui/status-tag";
import { useActionCall } from "@/lib/client/use-action-call";
import { openPrintWindow } from "@/lib/client/print-client";
import { useUserName } from "@/lib/client/user-lookup";
import { CurrencyCell, DateTimeCell } from "@/components/ui/table-cells";
import { METHOD_MAP, PAYMENT_METHOD_MAP, serviceTypeLabel } from "@/lib/shared/enum-maps";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { formatDateTime } from "@/lib/shared/format";

const DESC_COL = { xs: 1, sm: 1, md: 2, lg: 2, xl: 3 } as const;

export default function PaymentDetailPage() {
  const params = useParams();
  const id = String(params.id);
  // router not used after goBack migration
  const goBack = useGoBack("/payments");
  const { isMobile: _isMobile } = useResponsive();
  const { data: session } = useSession();
  const { data, isLoading, mutate } = useSWR<PaymentEntity>(`/api/payments/${id}`);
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

  const { run } = useActionCall({ baseUrl: `/api/payments/${id}`, reload: () => mutate() });
  // 后端存的是 userId,前端要展示姓名;查不到时 fallback 到原 id
  const recorderName = useUserName(payment?.recorderUserId ?? null, "—");
  const reconcileName = useUserName(payment?.reconcileUserId ?? null, "—");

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
  const canCancel = status === "PLANNED" && (payment.recorderUserId === userId || roleCode === "ADMIN" || roleCode === "FINANCE");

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
        meta={<StatusTag status={payment.status} domain="payment" />}
        actions={
          <Space wrap>
            <Button key="pdf" icon={<FilePdfOutlined />} onClick={() => openPrintWindow(`/api/payments/${id}/pdf`)}>导出 PDF</Button>
            {status === "PLANNED" && <Button type="primary" onClick={() => openActionModal("confirm")} disabled={!isFinance}>财务确认</Button>}
            {status === "CONFIRMED" && isFinance && (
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
      {payment.invoice && (
        <>
          <PageHeader level="section" title="关联发票" />
          <ProCard>
            <ProDescriptions column={DESC_COL} dataSource={payment.invoice} columns={[
              { title: "发票号", dataIndex: "invoiceNo" },
              { title: "金额", dataIndex: "amount", render: (v) => <CurrencyCell value={v as string} /> }
            ]} />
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
        maskClosable={!submittingAction}
        destroyOnHidden
      >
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
                    ? "请填写退回原因（金额/流水号/到账日录错等），业务员可见"
                    : "请填写退款原因，将记入操作记录"
                }
              />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </Page>
  );
}
