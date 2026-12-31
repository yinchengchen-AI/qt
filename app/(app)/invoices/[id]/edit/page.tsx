"use client";
import {
  ProForm,
  ProFormText,
  ProFormTextArea,
  ProFormSelect,
  ProFormDatePicker
} from "@ant-design/pro-components";
import { App as AntdApp, Button, Space, Tag, Typography } from "antd";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { ErrorBox } from "@/components/ui/callout";
import useSWR from "swr";
import { useEffect, useRef, useState } from "react";
import dayjs from "dayjs";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { FormSection, FormGrid, FormCard, SubmitBar, AmountTaxFields } from "@/components/form";
import { FormPageSkeleton } from "@/components/ui/form-page-skeleton";
import { proCustomRequest } from "@/lib/client/upload-client";
import { PreviewableProFormUploadButton as UploadButton } from "@/components/file/pro-form-upload-button";
import { AttachmentList, type AttachmentItem } from "@/components/file/attachment-list";
import type { AttachmentSnapshot } from "@/lib/types/entities";
import type { Invoice as InvoiceEntity } from "@/lib/types/entities";
import { useGoBack } from "@/lib/client/navigation";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { StatusTag } from "@/components/ui/status-tag";
import { applyApiFormError } from "@/lib/client/form-error";

const { Text } = Typography;

const INVOICE_TYPE_OPTIONS = [
  { value: "VAT_SPECIAL", label: "增值税专用发票" },
  { value: "VAT_GENERAL", label: "增值税普通发票" },
  { value: "VAT_ELECTRONIC", label: "增值税电子专票" },
  { value: "ELEC_NORMAL", label: "电子普通发票" }
];

const TITLE_TYPE_OPTIONS = [
  { value: "COMPANY", label: "公司" },
  { value: "PERSONAL", label: "个人" }
];

export default function EditInvoicePage() {
  const { data: session, status: sessionStatus } = useSession();
  const params = useParams();
  const id = String(params.id);
  const router = useRouter();
  const goBack = useGoBack(`/invoices/${id}`);
  const { message } = AntdApp.useApp();
  // ProForm 的 ProFormRef 类型未导出,用 any 承载动态表单引用
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const formRef = useRef<any>(null);
  const [form] = ProForm.useForm();
  const { data, isLoading, error: loadError, mutate } = useSWR<InvoiceEntity>(`/api/invoices/${id}`);
  // 抬头类型 state — 所有 hooks 必须在 early return 之前, 否则违反 rules-of-hooks
  const [titleType, setTitleType] = useState<"COMPANY" | "PERSONAL">("COMPANY");
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    if (data?.titleType === "PERSONAL" || data?.titleType === "COMPANY") {
      setTitleType(data.titleType);
    }
  }, [data?.titleType]);

  if (loadError) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑开票" />
        <ErrorBox title="发票加载失败" action={<Button size="small" onClick={() => void mutate()}>重试</Button>}>
          {(loadError as Error).message}
        </ErrorBox>
      </Page>
    );
  }
  if (isLoading || !data || sessionStatus === "loading") {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑开票" />
        <FormPageSkeleton />
      </Page>
    );
  }

  // 服务端 resolveAttachmentSnapshots 会按 id 回查 DB 并重写 uploadedBy / uploadedAt,
  // 这里仍然把原值带上, 与 contracts/[id]/edit 对齐, 避免 snapshot 与 DB 失同步
  const roleCode = session?.user?.roleCode ?? "";
  const me = (session?.user as { id?: string } | undefined)?.id;
  const isRestricted = roleCode === "SALES" || roleCode === "EXPERT";
  const canUpdate = hasPermissionInList(session?.user?.permissions, RESOURCE.INVOICE, ACTION.UPDATE);
  if (!canUpdate) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑开票" />
        <FormCard>
          <Text type="warning">当前角色无开票编辑权限, 仅可查看。如需修改请联系财务或管理员。</Text>
        </FormCard>
      </Page>
    );
  }
  // 行级隔离兜底: 与后端 updateInvoice 的 assertRecordWritable 同口径 (先 owner 后状态机)
  if (isRestricted && data.contract?.ownerUserId !== me) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑开票" />
        <FormCard>
          <Text type="warning">该发票归属其他销售负责的合同, 不可编辑。</Text>
        </FormCard>
      </Page>
    );
  }
  // 所有角色（含 ADMIN）仅草稿/已驳回可编辑票面，与后端事务内守卫一致
  if (data.status !== "DRAFT" && data.status !== "REJECTED") {
    return (
      <Page compact>
        <PageHeader
          back={goBack}
          title="编辑开票"
          meta={<StatusTag status={data.status} domain="invoice" />}
        />
        <FormCard>
          <Text type="warning">
            当前状态 <StatusTag status={data.status} domain="invoice" /> 不可编辑；仅草稿 / 已驳回可改，待审请先撤回，已开票请走红冲。
          </Text>
        </FormCard>
      </Page>
    );
  }

  const existingAttachments: AttachmentSnapshot[] = ((data.attachments ?? []) as Array<{
    id: string;
    name: string;
    mimeType: string;
    size: number;
    uploadedBy: string;
    uploadedAt: string;
    url: string | null;
  }>).map((a) => ({
    id: a.id,
    name: a.name,
    mimeType: a.mimeType,
    size: a.size,
    uploadedBy: a.uploadedBy,
    uploadedAt: a.uploadedAt,
    url: a.url ?? undefined
  }));
  const existingAttachmentItems: AttachmentItem[] = existingAttachments.map((a) => ({
    id: a.id,
    name: a.name,
    mimeType: a.mimeType,
    size: a.size,
    legacyUrl: a.url ?? undefined
  }));

  return (
    <Page compact>
      <PageHeader
        back={goBack}
        title="编辑开票"
        subtitle="修改金额/税率/抬头/备注等字段；发票号由财务在开票环节填写或更正"
        meta={<StatusTag status={data.status} domain="invoice" />}
      />
      <FormCard headerHint={`已选合同:${data.contractNo ?? data.contractId} · 客户:${data.customerName}。合同一旦绑定不可更换。`}>
        <ProForm
          submitter={false}
          formRef={formRef}
          form={form}
          layout="vertical"
          initialValues={{
            invoiceType: data.invoiceType,
            amount: data.amount ? Number(data.amount) : undefined,
            taxRate: data.taxRate != null ? Number(data.taxRate) : 0.06,
            applyDate: data.applyDate ? dayjs(data.applyDate) : undefined,
            expectedIssueDate: data.expectedIssueDate ? dayjs(data.expectedIssueDate) : undefined,
            dueDate: data.dueDate ? dayjs(data.dueDate) : undefined,
            titleType: data.titleType,
            titleName: data.titleName,
            taxNo: data.taxNo ?? undefined,
            bankName: data.bankName ?? undefined,
            bankAccount: data.bankAccount ?? undefined,
            address: data.address ?? undefined,
            phone: data.phone ?? undefined,
            remark: data.remark ?? undefined
          }}
          onFinish={async (values) => {
            if (submitting) return false;
            const existing = existingAttachments.map((a) => ({
              id: a.id,
              name: a.name,
              mimeType: a.mimeType,
              size: a.size,
              uploadedBy: a.uploadedBy,
              uploadedAt: a.uploadedAt
            }));
            const newlyUploaded = (values.attachments ?? [])
              .map((f: { response?: { id?: string; name?: string; mimeType?: string; size?: number; uploadedBy?: string; uploadedAt?: string } }) => f.response)
              .filter((r: { id?: string } | undefined): r is { id: string; name: string; mimeType: string; size: number; uploadedBy: string; uploadedAt: string } => Boolean(r && r.id));
            const merged = [...existing, ...newlyUploaded];
            if (merged.length > 5) {
              applyApiFormError(formRef.current, { message: "附件最多 5 个", details: [{ path: ["attachments"], message: "附件最多 5 个（含已有附件），请先删除部分旧附件" }] }, (text) => void message.error(text));
              return false;
            }
            setSubmitting(true);
            try {
            const optionalText = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
            const payload = {
              ...values,
              applyDate: values.applyDate ? dayjs(values.applyDate).toISOString() : undefined,
              expectedIssueDate: values.expectedIssueDate ? dayjs(values.expectedIssueDate).toISOString() : null,
              dueDate: values.dueDate ? dayjs(values.dueDate).toISOString() : null,
              taxNo: optionalText(values.taxNo),
              bankName: optionalText(values.bankName),
              bankAccount: optionalText(values.bankAccount),
              address: optionalText(values.address),
              phone: optionalText(values.phone),
              remark: optionalText(values.remark),
              attachments: merged
            };
            delete (payload as Record<string, unknown>).attachments_uploads;
            const res = await fetch(`/api/invoices/${id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify(payload)
            });
            const j = await res.json();
            if (j.code !== 0) {
              applyApiFormError(formRef.current, j, (text) => void message.error(text), "保存开票失败");
              return false;
            }
            message.success("开票已保存");
            await mutate();
            router.push(`/invoices/${id}`);
            return true;
            } catch (e) {
              message.error(e instanceof Error ? e.message : "网络异常，请稍后重试");
              return false;
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <FormSection title="关联合同" description="合同一旦绑定不可更换;如需变更请新建开票">
            <FormGrid columns={1}>
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>合同编号:</Text>
                <Text copyable>{data.contractNo ?? data.contractId}</Text>
                <Tag style={{ marginLeft: 8 }} color="blue">只读</Tag>
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>客户:</Text>
                <Text copyable>{data.customerName}</Text>
              </div>
            </FormGrid>
          </FormSection>

          <FormSection title="发票信息">
            <FormGrid columns={1}>
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>申请单号</Text>
                <div style={{ marginTop: 4 }}>
                  <Text copyable strong>{data.applicationNo}</Text>
                  <Tag color="blue" style={{ marginLeft: 8 }}>只读</Tag>
                </div>
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>正式发票号</Text>
                <div style={{ marginTop: 4 }}>
                  {data.invoiceNo ? (
                    <Text copyable strong>{data.invoiceNo}</Text>
                  ) : (
                    <Text type="secondary">待开具，出票时填写</Text>
                  )}
                  <Tag color="blue" style={{ marginLeft: 8 }}>只读</Tag>
                </div>
                <Text type="secondary" style={{ fontSize: 12 }}>正式发票号在财务「确认开票」时填写或更正；编辑保存不会改动该号码。</Text>
              </div>
            </FormGrid>
            <FormGrid columns={2}>
              <ProFormSelect
                name="invoiceType"
                label="发票类型"
                options={INVOICE_TYPE_OPTIONS}
                rules={[{ required: true, message: "请选择发票类型(必填)" }]}
                fieldProps={{ size: "large" }}
              />
              <ProFormSelect
                name="titleType"
                label="抬头类型"
                options={TITLE_TYPE_OPTIONS}
                rules={[{ required: true, message: "请选择抬头类型(必填)" }]}
                fieldProps={{
                  size: "large",
                  onChange: (v) => {
                    const next = (v as "COMPANY" | "PERSONAL") ?? "COMPANY";
                    setTitleType(next);
                    if (next === "PERSONAL" && form.getFieldValue("invoiceType") === "VAT_SPECIAL") {
                      form.setFieldValue("invoiceType", "VAT_GENERAL");
                    }
                  }
                }}
              />
            </FormGrid>
            <AmountTaxFields
              amountName="amount"
              amountLabel="含税金额"
              requiredMessage="请输入含税金额(必填)"
            />
            <FormGrid columns={2}>
              <ProFormDatePicker
                name="applyDate"
                label="申请日期"
                rules={[{ required: true, message: "请选择开票申请日期(必填)" }]}
                fieldProps={{ size: "large", style: { width: "100%" } }}
              />
              <ProFormDatePicker
                name="expectedIssueDate"
                label="预计开票日"
                fieldProps={{ size: "large", style: { width: "100%" } }}
              />
              <ProFormDatePicker
                name="dueDate"
                label="到期日"
                fieldProps={{ size: "large", style: { width: "100%" } }}
              />
            </FormGrid>
          </FormSection>

          <FormSection
            title="抬头信息"
            description={
              titleType === "COMPANY"
                ? "公司抬头:抬头名称必填;税号、开户行、银行账号、地址、电话均选填"
                : "个人抬头:抬头名称必填;税号、开户行、银行账号均选填"
            }
          >
            <FormGrid columns={1}>
              <ProFormText
                name="titleName"
                label="抬头名称"
                rules={[{ required: true, max: 100 }]}
                fieldProps={{ size: "large" }}
              />
            </FormGrid>
            <FormGrid columns={2}>
              <ProFormText
                name="taxNo"
                label="税号"
                placeholder={titleType === "COMPANY" ? "如:91330100MA0XXXXXXX(18 位)" : "个人抬头无需税号, 可空"}
                fieldProps={{ size: "large", maxLength: 30 }}
              />
              <ProFormText
                name="bankName"
                label="开户行"
                placeholder="如:工商银行杭州武林支行(选填)"
                fieldProps={{ size: "large", maxLength: 50 }}
              />
              <ProFormText
                name="bankAccount"
                label="银行账号"
                placeholder="请输入对公账号(选填)"
                fieldProps={{ size: "large", maxLength: 50 }}
              />
              <ProFormText
                name="address"
                label="地址"
                placeholder={data.address ? `已填:${data.address}` : "请输入公司注册地址或开票地址"}
                fieldProps={{ size: "large", maxLength: 200 }}
              />
              <ProFormText
                name="phone"
                label="电话"
                placeholder={data.phone ?? "如:13800001111 (选填)"}
                fieldProps={{ size: "large", maxLength: 20 }}
              />
            </FormGrid>
            <FormGrid columns={1}>
              <ProFormTextArea
                name="remark"
                label="备注"
                placeholder="如:特殊开票要求、对方收件信息等 (选填)"
                fieldProps={{ size: "large", maxLength: 500, autoSize: { minRows: 2, maxRows: 6 } }}
              />
            </FormGrid>
          </FormSection>

          <FormSection
            title="支持凭证"
            description={`电子发票 PDF、银行回单等凭证（当前已有 ${existingAttachments.length} 个，合计最多 5 个）`}
          >
            <FormGrid columns={1}>
              <AttachmentList
                items={existingAttachmentItems}
                onDeleted={() => mutate()}
              />
              <UploadButton
                name="attachments"
                label="追加附件"
                max={5}
                fieldProps={{
                  name: "file",
                  // 与合同编辑一致：先传 tmp/，保存表单时再绑定并写快照，取消保存不遗留孤儿绑定
                  customRequest: proCustomRequest({ invoiceId: null })
                }}
              />
            </FormGrid>
          </FormSection>

          <Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              草稿状态可改;保存后仍是 <Tag color="blue">草稿</Tag>,可在详情页提交审核。
            </Text>
          </Space>
          <SubmitBar
            loading={submitting}
            onSubmit={() => formRef.current?.submit()}
            onCancel={goBack}
            submitText="保存开票"
          />
        </ProForm>
      </FormCard>
    </Page>
  );
}
