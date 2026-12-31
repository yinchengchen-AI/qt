"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ProForm,
  ProFormText,
  ProFormTextArea,
  ProFormSelect,
  ProFormDatePicker
} from "@ant-design/pro-components";
import { App as AntdApp, Button, Form, Space, Tooltip, Typography } from "antd";
import { FileSearchOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { StatusTag } from "@/components/ui/status-tag";
import { useSession } from "next-auth/react";
import { useParams, useRouter } from "next/navigation";
import { useGoBack } from "@/lib/client/navigation";
import useSWR from "swr";
import { useDict, useDictLabelMap, groupDictByLegacy } from "@/lib/client/dict-client";
import { appendDisabledOptionToGroups } from "@/lib/shared/dict-options";
import { useContractTitleAutofill } from "@/lib/client/use-contract-title-autofill";
import { toIsoDateTime } from "@/lib/shared/format";
import { useUserName } from "@/lib/client/user-lookup";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { FormSection, FormGrid, FormCard, SubmitBar, AmountTaxFields } from "@/components/form";
import { FormPageSkeleton } from "@/components/ui/form-page-skeleton";
import { proCustomRequest } from "@/lib/client/upload-client";
import { PreviewableProFormUploadButton as UploadButton } from "@/components/file/pro-form-upload-button";
import { AttachmentList, type AttachmentItem } from "@/components/file/attachment-list";
import type { PrefillFieldName } from "@/lib/validators/contract";
import { ContractPrefillModal, toPrefillAttachmentOptions, type PrefillAttachmentOption } from "@/app/(app)/contracts/_components/contract-prefill-modal";
import { getAiJson } from "@/lib/client/ai-task-poll";
import type { AiCapabilities } from "@/server/services/ai/orchestrator";
import { applyApiFormError } from "@/lib/client/form-error";

const { Text } = Typography;

const PAYMENT_METHOD_OPTIONS = [
  { value: "LUMP_SUM", label: "一次性" },
  { value: "BY_PHASE", label: "按阶段" },
  { value: "BY_MONTH", label: "按月" },
  { value: "BY_QUARTER", label: "按季" }
];


export default function EditContractPage() {
  const { data: session } = useSession();
  const params = useParams();
  const id = String(params.id);
  const router = useRouter();
  const goBack = useGoBack("/contracts");
  const { message } = AntdApp.useApp();
  // ProForm 的 ProFormRef 类型未导出,用 any 承载动态表单引用
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const formRef = useRef<any>(null);
  const { data, isLoading } = // eslint-disable-next-line @typescript-eslint/no-explicit-any -- edit page reads many dynamic fields
  useSWR<any>(`/api/contracts/${id}`);
  // 非 admin 的签订人只读展示用 (admin 走下拉选择); hook 必须在 early return 之前调用
  const signerName = useUserName((data as { signerId?: string } | undefined)?.signerId);
  const serviceType = useDict("SERVICE_TYPE");
  const serviceTypeOptions = useMemo(() => groupDictByLegacy(serviceType), [serviceType]);
  const serviceTypeLabelMap = useDictLabelMap("SERVICE_TYPE");
  const { tryAutoFill, syncFromInitial, setAutoFilledBaseline } = useContractTitleAutofill({
    formRef,
    serviceType,
    customerName: (() => {
              const raw = (data as { customerName?: unknown } | undefined)?.customerName;
              return typeof raw === "string" ? raw : "";
            })()
  });
  const roleCode = (session?.user as { roleCode?: string } | undefined)?.roleCode;
  const isAdmin = roleCode === "ADMIN";
  const me = (session?.user as { id?: string } | undefined)?.id;
  const [prefillOpen, setPrefillOpen] = useState(false);
  const [prefillEnabled, setPrefillEnabled] = useState(false);
  const [newAttachments, setNewAttachments] = useState<PrefillAttachmentOption[]>([]);
  const [appliedAi, setAppliedAi] = useState<{ taskId: string; appliedFields: PrefillFieldName[] } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getAiJson<AiCapabilities>("/api/ai/capabilities")
      .then((cap) => { if (!cancelled) setPrefillEnabled(cap.configured && cap.enabled.prefill); })
      .catch(() => { if (!cancelled) setPrefillEnabled(false); });
    return () => { cancelled = true; };
  }, []);

  if (isLoading || !data) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑合同" />
        <FormPageSkeleton />
      </Page>
    );
  }

  // 状态机门控: 新模型下, 非 admin 仅 DRAFT 可编辑;
  // admin 任意态都能打开编辑页 (跟后端 service 同步).
  // 业务/财务/行政角色在 ACTIVE/CLOSED 状态下打开会提示不可编辑.
  // 直接访问兜底: 非 admin 打开他人合同编辑页 → 无权限 (与后端 assertRecordWritable 同口径)
  if (!isAdmin && data.ownerUserId !== me) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑合同" />
        <FormCard>
          <Text type="warning">无权编辑他人合同, 仅合同负责人或管理员可编辑。</Text>
        </FormCard>
      </Page>
    );
  }
  if (!isAdmin && data.status !== "DRAFT") {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑合同" />
        <FormCard>
          <Text type="warning">
            当前状态 <StatusTag status={data.status} domain="contract" /> 不可编辑;仅 草稿 可改 (管理员可改任意状态)。
          </Text>
        </FormCard>
      </Page>
    );
  }

  // 既有标题若就是自动生成的格式,初始化 hook 的 ref 让后续 serviceType/signDate 改动顺带重算;
  // 手工改过的标题不动
  if (data) {
    const y = data.signDate ? new Date(data.signDate).getFullYear() : null;
    syncFromInitial(data.title, data.serviceType, y);
  }

  return (
    <Page compact>
      <PageHeader
        back={goBack}
        title="编辑合同"
        subtitle="客户与创建人不可修改;合同编号、服务起止期可改;止期必须晚于起期,否则无法保存"
        actions={(
          <Tooltip title={prefillEnabled ? "从合同原件提取建议值，逐项勾选后再覆盖表单" : "AI 服务未配置或预填功能未开启"}>
            <Button icon={<FileSearchOutlined />} disabled={!prefillEnabled} onClick={() => setPrefillOpen(true)}>
              从附件识别预填
            </Button>
          </Tooltip>
        )}
      />
      <FormCard headerHint="客户一旦签约不可更换，如需更换请新建合同后再迁移数据">
        <ProForm
          submitter={false}
          formRef={formRef}
          layout="vertical"
          onValuesChange={(changed) => {
            if (changed && typeof changed === "object" && "attachments" in changed) setNewAttachments(toPrefillAttachmentOptions(changed.attachments));
          }}
          initialValues={{
            contractNo: data.contractNo,
            title: data.title,
            serviceType: data.serviceType,
            paymentMethod: data.paymentMethod,
            signerId: data.signerId,
            ownerUserId: data.ownerUserId,
            remark: data.remark ?? undefined,
            signDate: data.signDate ? new Date(data.signDate) : undefined,
            startDate: data.startDate ? new Date(data.startDate) : undefined,
            endDate: data.endDate ? new Date(data.endDate) : undefined,
            totalAmount: data.totalAmount ? Number(data.totalAmount) : undefined,
            taxRate: data.taxRate != null ? Number(data.taxRate) : 0.06,
            // 合同结构化交付物 (deliverables) 已下线; 实际交付文件走 Attachment.isDeliverable
          }}
          onFinish={async (values) => {
            if (submitting) return false;
            // 新上传的(从 ProFormUploadButton):[{ uid, name, status, response: { id, ... } }]
            // 与已有(data.attachments)合并,一起发给后端
            const existing = (data.attachments ?? []) as Array<{ id: string; name: string; mimeType: string; size: number; uploadedBy: string; uploadedAt: string }>;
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
            const payload = {
              ...values,
              signDate: toIsoDateTime(values.signDate),
              startDate: toIsoDateTime(values.startDate),
              endDate: toIsoDateTime(values.endDate),
              // 合同结构化交付物 (deliverables) 已下线; 实际交付文件走 Attachment.isDeliverable
              attachments: merged
            };
            // 非 admin 不提交 ownerUserId / signerId (字段未渲染; initialValues 里的值也要剥掉),
            // 服务端对非 admin 变更负责人/签订人会 422
            if (!isAdmin) {
              delete (payload as Record<string, unknown>).ownerUserId;
              delete (payload as Record<string, unknown>).signerId;
            }
            if (appliedAi) {
              (payload as Record<string, unknown>).aiProposalTaskId = appliedAi.taskId;
              (payload as Record<string, unknown>).aiAppliedFields = appliedAi.appliedFields;
            }
            const res = await fetch(`/api/contracts/${id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify(payload)
            });
            const j = await res.json();
            if (j.code !== 0) {
              const mappedError = j.errorCode === "INVOICE_OVER_LIMIT" || j.errorCode === "PAYMENT_OVER_CONTRACT"
                ? { ...j, details: [{ path: ["totalAmount"], message: j.message }] }
                : j;
              applyApiFormError(formRef.current, mappedError, (text) => void message.error(text), "保存合同失败");
              return false;
            }
            message.success("合同已保存");
            router.push(`/contracts/${id}`);
            return true;
            } catch (e) {
              message.error(e instanceof Error ? e.message : "网络异常，请稍后重试");
              return false;
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <FormSection title="客户">
            <FormGrid columns={1}>
              <div>
                <Text type="secondary" style={{ fontSize: 12 }}>客户：</Text>
                <Text copyable>{data.customerName}</Text>
              </div>
            </FormGrid>
          </FormSection>

          <FormSection title="合同信息">
            <FormGrid columns={2}>
              <ProFormText
                name="contractNo"
                label="合同编号"
                rules={[
                  { required: true, message: "请输入合同编号（必填）" },
                  { min: 1, max: 50 }
                ]}
                fieldProps={{ size: "large" }}
              />
              <ServiceTypeFormSelect
                options={serviceTypeOptions}
                labelMap={serviceTypeLabelMap}
                onAutoFill={() => tryAutoFill()}
              />
              <ProFormText
                name="title"
                label="合同标题"
                rules={[
                  { required: true, message: "请输入合同标题（必填）" },
                  { min: 2, max: 200 }
                ]}
                fieldProps={{ size: "large" }}
              />
              <ProFormSelect
                name="paymentMethod"
                label="付款方式"
                options={PAYMENT_METHOD_OPTIONS}
                rules={[{ required: true, message: "请选择付款方式（必填）" }]}
                fieldProps={{ size: "large" }}
              />
              {isAdmin ? (
                <ProFormSelect
                  name="signerId"
                  label="签订人"
                  placeholder="按姓名 / 工号搜索员工"
                  tooltip="管理员可改为任意在职员工，用于代录修正"
                  showSearch
                  rules={[{ required: true, message: "请选择合同签订人（必填）" }]}
                  fieldProps={{
                    size: "large",
                    optionFilterProp: "label"
                  }}
                  request={async (params: { keyWords?: string }) => {
                    const qs = new URLSearchParams();
                    qs.set("pageSize", "100");
                    qs.set("status", "ACTIVE");
                    qs.set("keyword", params.keyWords ?? "");
                    const r = await fetch(`/api/users?${qs}`, { credentials: "include" });
                    const j = await r.json();
                    if (j.code !== 0) return [];
                    return (j.data.list as Array<{ id: string; name: string; employeeNo: string }>).map((u) => ({
                      value: u.id,
                      label: `${u.name} (${u.employeeNo})`
                    }));
                  }}
                />
              ) : (
                // 非 admin 不可变更签订人 (服务端 422), 只读展示
                <div>
                  <Text type="secondary" style={{ fontSize: 12 }}>签订人：</Text>
                  <Text>{signerName}</Text>
                </div>
              )}
              {isAdmin ? (
                <ProFormSelect
                  name="ownerUserId"
                  label="负责人"
                  placeholder="按姓名 / 工号搜索员工"
                  tooltip="管理员可改为任意在职员工，业务上等同于把合同转交给对方"
                  showSearch
                  rules={[{ required: true, message: "请选择合同负责人（必填）" }]}
                  fieldProps={{
                    size: "large",
                    optionFilterProp: "label"
                  }}
                  request={async (params: { keyWords?: string }) => {
                    const qs = new URLSearchParams();
                    qs.set("pageSize", "100");
                    qs.set("status", "ACTIVE");
                    qs.set("keyword", params.keyWords ?? "");
                    const r = await fetch(`/api/users?${qs}`, { credentials: "include" });
                    const j = await r.json();
                    if (j.code !== 0) return [];
                    return (j.data.list as Array<{ id: string; name: string; employeeNo: string }>).map((u) => ({
                      value: u.id,
                      label: `${u.name} (${u.employeeNo})`
                    }));
                  }}
                />
              ) : (
                // 非 admin 不可变更负责人 (服务端 422), 只读展示
                <div>
                  <Text type="secondary" style={{ fontSize: 12 }}>负责人：</Text>
                  <Text>{data.ownerName || "—"}</Text>
                </div>
              )}
            </FormGrid>
          </FormSection>

          <FormSection title="服务期">
            <FormGrid columns={3}>
              <ProFormDatePicker
                name="signDate"
                label="签订日期"
                rules={[{ required: true }]}
                fieldProps={{
                  size: "large",
                  style: { width: "100%" },
                  onChange: () => tryAutoFill()
                }}
              />
              <ProFormDatePicker name="startDate" label="服务起期" rules={[{ required: true }]} fieldProps={{ size: "large", style: { width: "100%" } }} />
              <ProFormDatePicker
                name="endDate"
                label="服务止期"
                rules={[
                  { required: true, message: "请选择服务止期（必填，且晚于起期）" },
                  ({ getFieldValue }: { getFieldValue: (name: string) => unknown }) => ({
                    validator(_: unknown, value: unknown) {
                      const start = getFieldValue("startDate") as string | number | Date | null | undefined;
                      if (!value || !start) return Promise.resolve();
                      const d = new Date(value as string | number | Date);
                      const s = new Date(start);
                      if (Number.isNaN(d.getTime()) || Number.isNaN(s.getTime())) return Promise.resolve();
                      if (d.getTime() <= s.getTime()) {
                        return Promise.reject(new Error("服务止期必须晚于起期"));
                      }
                      return Promise.resolve();
                    }
                  })
                ]}
                fieldProps={{ size: "large", style: { width: "100%" } }}
              />
            </FormGrid>
          </FormSection>

          <FormSection title="金额与税率">
            <AmountTaxFields
              amountName="totalAmount"
              amountLabel="合同总额（含税）"
              requiredMessage="请输入合同总额（必填）"
            />
          </FormSection>

          <FormSection title="备注">
            <FormGrid columns={1}>
              <ProFormTextArea
                name="remark"
                label="合同备注"
                placeholder="选填，500 个字符以内"
                rules={[{ max: 500, message: "备注不超过 500 个字符" }]}
                fieldProps={{
                  autoSize: { minRows: 3, maxRows: 6 },
                  showCount: true,
                  maxLength: 500
                }}
              />
            </FormGrid>
          </FormSection>

          <FormSection title="合同附件" description={`已有附件 ${(data.attachments ?? []).length} 个，合计最多 5 个；已有附件删除请到详情页操作`}>
            <FormGrid columns={1}>
              <AttachmentList
                items={(data.attachments ?? []) as AttachmentItem[]}
                allowDelete={false}
                showHeader={false}
              />
              {(data.attachments ?? []).length >= 5 ? (
                <Text type="secondary" style={{ fontSize: 12 }}>已达 5 个附件上限，如需追加请先在详情页删除旧附件。</Text>
              ) : (
                <UploadButton
                  name="attachments"
                  label="新增附件"
                  max={Math.max(1, 5 - (data.attachments ?? []).length)}
                  fieldProps={{
                    name: "file",
                    // 先传 tmp/，保存表单成功后才由后端绑定并写入 JSON 快照；取消编辑不产生孤儿绑定
                    customRequest: proCustomRequest({ contractId: null })
                  }}
                />
              )}
            </FormGrid>
          </FormSection>

          <Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              客户不可更换;草稿状态下可编辑合同编号及其它字段 (管理员可在任意状态下修改)。
            </Text>
          </Space>
          <SubmitBar
            loading={submitting}
            onSubmit={() => formRef.current?.submit()}
            onCancel={() => router.push(`/contracts/${id}`)}
            submitText="保存修改"
          />
        </ProForm>
      </FormCard>
      <ContractPrefillModal
        open={prefillOpen}
        onClose={() => setPrefillOpen(false)}
        mode="EDIT"
        contractId={id}
        attachments={[...toPrefillAttachmentOptions(data.attachments), ...newAttachments]}
        getCurrentValues={() => formRef.current?.getFieldsValue?.() ?? {}}
        getCurrentDisplay={(name) => {
          const raw = (formRef.current?.getFieldValue?.(name) ?? undefined) as unknown;
          if (name === "serviceType") return serviceType.find((d) => d.code === raw)?.label ?? (raw ? String(raw) : "");
          if (name === "paymentMethod") return PAYMENT_METHOD_OPTIONS.find((o) => o.value === raw)?.label ?? (raw ? String(raw) : "");
          if (name === "taxRate" && raw !== undefined && raw !== null) return `${Math.round(Number(raw) * 100)}%`;
          if ((name === "signDate" || name === "startDate" || name === "endDate") && raw) return dayjs(raw as string).isValid() ? dayjs(raw as string).format("YYYY-MM-DD") : "";
          if (name === "totalAmount" && raw !== undefined && raw !== null && raw !== "") return `¥${Number(raw).toFixed(2)}`;
          return raw === undefined || raw === null ? "" : String(raw);
        }}
        isFieldTouched={(name) => {
          const form = formRef.current;
          return typeof form?.isFieldTouched === "function" ? Boolean(form.isFieldTouched(name)) : false;
        }}
        onApply={(res) => {
          formRef.current?.setFieldsValue(res.values);
          if (typeof res.values.title === "string") setAutoFilledBaseline("");
          setAppliedAi({ taskId: res.taskId, appliedFields: res.appliedFields });
          message.success(`已应用 ${res.appliedFields.length} 个预填字段，请核对后保存`);
        }}
      />
    </Page>
  );
}

function ServiceTypeFormSelect({
  options,
  labelMap,
  onAutoFill
}: {
  options: ReturnType<typeof groupDictByLegacy>;
  labelMap: Record<string, string>;
  onAutoFill: () => void;
}) {
  const form = Form.useFormInstance();
  const currentServiceType = Form.useWatch("serviceType", form) as string | undefined;
  return (
    <ProFormSelect
      name="serviceType"
      label="服务类型"
      options={appendDisabledOptionToGroups(options, labelMap, currentServiceType)}
      showSearch
      rules={[{ required: true, message: "请选择服务类型（必填）" }]}
      fieldProps={{
        size: "large",
        onChange: onAutoFill
      }}
    />
  );
}
