"use client";
import {
  ProForm,
  ProFormText,
  ProFormSelect,
  ProFormDigit,
  ProFormDatePicker
} from "@ant-design/pro-components";
import { Alert, App as AntdApp, Space, Typography } from "antd";
import { useSession } from "next-auth/react";
import { ErrorBox } from "@/components/ui/callout";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import dayjs from "dayjs";
import { toIsoDateTime, formatCurrency } from "@/lib/shared/format";
import { useRouter, useSearchParams } from "next/navigation";
import { useGoBack } from "@/lib/client/navigation";
import { useEffect, useRef, useState } from "react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { FormSection, FormGrid, FormCard, SubmitBar } from "@/components/form";
import { applyApiFormError } from "@/lib/client/form-error";

const { Text } = Typography;

const PAYMENT_METHOD_OPTIONS = [
  { value: "BANK_TRANSFER", label: "银行转账" },
  { value: "CHECK", label: "支票" },
  { value: "CASH", label: "现金" },
  { value: "WECHAT", label: "微信" },
  { value: "ALIPAY", label: "支付宝" },
  { value: "OTHER", label: "其他" }
];

type Contract = {
  id: string;
  contractNo: string;
  title: string;
  totalAmount: string;
  status: string;
  customerName: string;
  ownerUserId: string;
};

type Invoice = {
  id: string;
  invoiceNo: string;
  amount: string;
  remainingPayableAmount?: number;
  contractId: string;
  status: string;
};

export default function NewPaymentPage() {
  const router = useRouter();
  const goBack = useGoBack("/payments");
  const search = useSearchParams();
  const presetContract = search.get("contractId") ?? undefined;
  const presetInvoice = search.get("invoiceId") ?? undefined;
  const { message, modal } = AntdApp.useApp();
  const { data: session, status: sessionStatus } = useSession();
  const me = session?.user?.id;
  const roleCode = session?.user?.roleCode ?? "";
  // 完结补录: 仅 ADMIN/FINANCE 可在 CLOSED 合同上补录回款 (服务端二次校验同口径)
  const canBackfill = roleCode === "ADMIN" || roleCode === "FINANCE";
  const canCreatePayment = hasPermissionInList(session?.user?.permissions, RESOURCE.PAYMENT, ACTION.CREATE);
  const isRestricted = roleCode === "SALES" || roleCode === "EXPERT";
  // ProForm 的 ProFormRef 类型未导出,用 any 承载动态表单引用
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const formRef = useRef<any>(null);
  const [form] = ProForm.useForm();
  const [pickedContract, setPickedContract] = useState<Contract | null>(null);
  const [selectedContractId, setSelectedContractId] = useState<string | undefined>(presetContract);
  const [submitting, setSubmitting] = useState(false);
  const lastAutoAmountRef = useRef<number | undefined>(undefined);

  // URL 带 contractId / invoiceId 进入时预载合同与关联关系，使完结补录和单票回款走同一口径。
  useEffect(() => {
    if (!presetContract && !presetInvoice) return;
    let cancelled = false;
    void (async () => {
      try {
        let contractId = presetContract;
        if (!contractId && presetInvoice) {
          const ir = await fetch(`/api/invoices/${presetInvoice}`, { credentials: "include" });
          const ij = await ir.json();
          if (!cancelled && ij.code === 0 && ij.data?.contractId) {
            contractId = String(ij.data.contractId);
            setSelectedContractId(contractId);
            form.setFieldsValue({ contractId, invoiceId: presetInvoice });
          }
        }
        if (!contractId) return;
        const r = await fetch(`/api/contracts/${contractId}`, { credentials: "include" });
        const j = await r.json();
        if (!cancelled && j.code === 0) {
          setPickedContract(j.data as Contract);
          setSelectedContractId(String(j.data.id ?? contractId));
          form.setFieldsValue({ contractId: String(j.data.id ?? contractId) });
        }
      } catch {
        // 预载失败不阻塞表单, 用户仍可手动搜索选择
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [presetContract, presetInvoice, form]);

  // 合同已完结(CLOSED): 仅 ADMIN/FINANCE 可走 force 旁路补录回款, 其余角色拦截并提示
  const pickedClosed = pickedContract?.status === "CLOSED";

  if (sessionStatus !== "loading" && !canCreatePayment) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="登记回款" />
        <ErrorBox title="无回款登记权限">当前账号没有 PAYMENT.CREATE 权限，无法登记回款。</ErrorBox>
      </Page>
    );
  }

  return (
    <Page compact>
      <PageHeader
        back={goBack}
        title="登记回款"
        subtitle="登记银行到账流水，与发票、合同自动对账"
      />
      <FormCard
        headerHint={
          pickedContract
            ? `合同：${pickedContract.contractNo}（${pickedContract.customerName}）；选发票后按剩余可登记额度建议填写，可改为部分金额`
            : "选合同后，发票下拉只显示同合同已开具的正额发票；留空表示合同预收款"
        }
      >
        <ProForm
          submitter={false}
          formRef={formRef}
          form={form}
          layout="vertical"
          initialValues={{
            contractId: presetContract,
            invoiceId: presetInvoice,
            receivedAt: dayjs(),
            method: "BANK_TRANSFER"
          }}
          onFinish={async (values) => {
            if (submitting) return false;
            if (pickedClosed && !canBackfill) {
              message.error("合同已完结，仅管理员或财务可补录回款");
              return false;
            }
            // 完结补录是重操作: 提交前二次确认, 确认才走后端 force 旁路
            if (pickedClosed) {
              const confirmed = await modal.confirm({
                title: "该合同已完结，确认补录回款？",
                content: "提交后将写入 [FORCE_BACKFILL] 审计标记与操作日志，金额仍受合同总额上限约束。",
                okText: "确认补录",
                cancelText: "再想想"
              });
              if (!confirmed) return false;
            }
            setSubmitting(true);
            try {
            const payload = {
              ...values,
              receivedAt: toIsoDateTime(values.receivedAt),
              // 完结补录: admin/财务走后端 force 旁路 (createPayment 二次校验角色 + CLOSED)
              ...(pickedClosed && canBackfill ? { force: true, forceReason: values.forceReason } : {})
            };
            const res = await fetch("/api/payments", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify(payload)
            });
            const j = await res.json();
            if (j.code !== 0) {
              applyApiFormError(formRef.current, j, (text) => void message.error(text), "登记回款失败");
              return false;
            }
            message.success(pickedClosed && canBackfill ? "补录回款已确认入账" : "回款已登记（计划中）");
            router.push(`/payments/${j.data.id}`);
            return true;
            } catch (e) {
              message.error(e instanceof Error ? e.message : "网络异常，请稍后重试");
              return false;
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <FormSection title="合同与发票" description="合同必填；发票选填，留空表示合同预收款">
            <FormGrid columns={1}>
              <ProFormSelect
                name="contractId"
                label="合同"
                placeholder="搜索合同号或合同标题"
                showSearch
                rules={[{ required: true, message: "请选择合同（必填）" }]}
                fieldProps={{ size: "large", optionFilterProp: "label" }}
                request={async (params: { keyWords?: string }) => {
                  const qs = new URLSearchParams();
                  qs.set("pageSize", "1000");
                  qs.set("keyword", params.keyWords ?? "");
                  const r = await fetch(`/api/contracts?${qs}`, { credentials: "include" });
                  const j = await r.json();
                  if (j.code !== 0) return [];
                  const mapped = (j.data.list as Contract[])
                    // ACTIVE 正常登记; CLOSED 仅用于"完结补录"(仅 ADMIN/FINANCE 的选项可见, 见 pickedClosed 逻辑)
                    .filter((c) => c.status === "ACTIVE" || (canBackfill && c.status === "CLOSED"))
                    .filter((c) => !isRestricted || c.ownerUserId === me)
                    .map((c) => ({
                      value: c.id,
                      label: `${c.contractNo} · ${c.title} · ${formatCurrency(c.totalAmount)}${c.status === "CLOSED" ? "（已完结）" : ""}`,
                      contract: c
                    }));
                  if (pickedContract && !mapped.some((o) => o.value === pickedContract.id)) {
                    mapped.unshift({
                      value: pickedContract.id,
                      label: `${pickedContract.contractNo} · ${pickedContract.title} · ${formatCurrency(pickedContract.totalAmount)}`,
                      contract: pickedContract
                    });
                  }
                  return mapped;
                }}
                onChange={async (
                  value: unknown,
                  opt: { value: string; contract?: Contract } | unknown
                ) => {
                  const o = opt as { value: string; contract?: Contract } | undefined;
                  setPickedContract(o?.contract ?? null);
                  setSelectedContractId(value ? String(value) : undefined);
                  form.setFieldValue("invoiceId", undefined);
                  if (form.getFieldValue("amount") === lastAutoAmountRef.current) {
                    form.setFieldValue("amount", undefined);
                  }
                  lastAutoAmountRef.current = undefined;
                }}
              />
            </FormGrid>
            <FormGrid columns={1}>
              <ProFormSelect
                name="invoiceId"
                label="发票"
                placeholder={selectedContractId ? "选同合同已开具的发票；留空表示合同预收款" : "请先选择合同"}
                disabled={!selectedContractId}
                showSearch
                allowClear
                params={{ contractId: selectedContractId ?? "" }}
                fieldProps={{ size: "large", optionFilterProp: "label" }}
                request={async (params: { keyWords?: string; contractId?: string }) => {
                  const cid = params.contractId;
                  if (!cid) return [];
                  const qs = new URLSearchParams();
                  qs.set("pageSize", "100");
                  qs.set("status", "ISSUED");
                  qs.set("contractId", cid);
                  qs.set("keyword", params.keyWords ?? "");
                  const r = await fetch(`/api/invoices?${qs}`, { credentials: "include" });
                  const j = await r.json();
                  if (j.code !== 0) {
                    void message.error(j.message || "加载发票列表失败");
                    return [];
                  }
                  return (j.data.list as Invoice[])
                    .filter((i) => Number(i.amount) > 0)
                    .map((i) => {
                      const remaining = i.remainingPayableAmount ?? Number(i.amount);
                      return {
                        value: i.id,
                        label: `${i.invoiceNo} · ${formatCurrency(i.amount)}（可登记 ${formatCurrency(remaining)}）`,
                        remainingAmount: remaining,
                        disabled: remaining <= 0
                      };
                    });
                }}
                onChange={(value: unknown, opt: { remainingAmount?: number } | unknown) => {
                  if (!value) return;
                  const remaining = (opt as { remainingAmount?: number } | undefined)?.remainingAmount;
                  if (typeof remaining === "number" && Number.isFinite(remaining) && remaining > 0) {
                    form.setFieldValue("amount", remaining);
                    lastAutoAmountRef.current = remaining;
                  }
                }}
              />
            </FormGrid>
          </FormSection>

          {pickedClosed ? (
            <FormSection title="完结补录" description={canBackfill ? "合同已完结，需填写补录原因后提交（系统将记录 FORCE_BACKFILL 审计标记）" : "合同已完结，普通账号不可登记回款"}>
              <FormGrid columns={1}>
                {canBackfill ? (
                  <ProFormText
                    name="forceReason"
                    label="补录原因"
                    placeholder="必填：说明为何完结合同后仍有回款到账（如尾款/质保金晚到账）"
                    rules={[{ required: true, message: "完结合同补录回款必须填写原因" }]}
                    fieldProps={{ size: "large", maxLength: 500, showCount: true }}
                  />
                ) : (
                  <Alert type="warning" showIcon message="该合同已完结，仅管理员或财务可补录回款；如需登记请联系管理员或财务操作。" />
                )}
              </FormGrid>
            </FormSection>
          ) : null}

          <FormSection title="金额与到账">
            <FormGrid columns={2}>
              <ProFormDigit
                name="amount"
                label="金额"
                min={0.01}
                rules={[{ required: true, message: "请输入金额（必填）" }]}
                fieldProps={{
                  size: "large",
                  precision: 2,
                  prefix: "¥"
                }}
              />
              <ProFormDatePicker
                name="receivedAt"
                label="到账日"
                rules={[{ required: true, message: "请选择到账日（必填）" }]}
                fieldProps={{
                  size: "large",
                  style: { width: "100%" },
                  disabledDate: (d: dayjs.Dayjs) => Boolean(d && d.isAfter(dayjs(), "day"))
                }}
              />
              <ProFormSelect
                name="method"
                label="收款方式"
                options={PAYMENT_METHOD_OPTIONS}
                rules={[{ required: true, message: "请选择收款方式（必填）" }]}
                fieldProps={{ size: "large" }}
              />
              <ProFormText
                name="bankRefNo"
                label="银行流水号"
                placeholder="财务确认时必填；全局唯一，建议粘贴银行流水"
                tooltip="确认入账必填；完结补录会直接确认入账，因此补录时必填"
                rules={[{ required: pickedClosed, message: "完结合同补录直接确认入账，必须填写银行流水号" }]}
                fieldProps={{ size: "large", maxLength: 50 }}
              />
            </FormGrid>
          </FormSection>

          <FormSection title="收款方信息">
            <FormGrid columns={2}>
              <ProFormText
                name="bankName"
                label="收款行"
                placeholder="请输入实际到账的银行名称"
                fieldProps={{ size: "large", maxLength: 50 }}
              />
              <ProFormText
                name="remark"
                label="备注"
                placeholder="备注信息（选填）"
                fieldProps={{ size: "large", maxLength: 200, showCount: true }}
              />
            </FormGrid>
          </FormSection>

          <Space>
            <Text type="secondary" style={{ fontSize: 12 }}>
              登记后状态为「计划中」；
              财务确认后变为「已确认」，可对账。
            </Text>
          </Space>
          <SubmitBar
            loading={submitting}
            onSubmit={() => formRef.current?.submit()}
            onCancel={goBack}
            submitText="登记回款"
          />
        </ProForm>
      </FormCard>
    </Page>
  );
}
