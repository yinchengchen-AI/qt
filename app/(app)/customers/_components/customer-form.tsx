"use client";

import React, { useRef, useState } from "react";

import {
  ProForm,
  ProFormText,
  ProFormSelect,
  ProFormTextArea
} from "@ant-design/pro-components";
import { App as AntdApp, Form } from "antd";
import { useSession } from "next-auth/react";
import { useDict, useDictLabelMap } from "@/lib/client/dict-client";
import { withInactiveCurrentOption } from "@/lib/shared/dict-options";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { FormSection, FormGrid, FormCard, SubmitBar } from "@/components/form";
import { LocationCascader } from "@/components/form/LocationCascader";
import { RemoteEntitySelect } from "@/components/form/remote-entity-select";
import { useUserName } from "@/lib/client/user-lookup";
import { ZHEJIANG_DIVISIONS } from "@/lib/shared/china-divisions";
import { isValidCreditCode } from "@/lib/customer/credit-code";
import { applyApiFormError } from "@/lib/client/form-error";
import { buildCustomerFormPayload } from "@/lib/customer/form-payload";
import { codesForDivisionLabels, labelsForDivisionCodes, mergeRegionIntoAddress } from "@/lib/customer/region-form";

export type CustomerFormValues = {
  name?: string;
  shortName?: string | null;
  unifiedSocialCreditCode?: string | null;
  customerType?: string;
  industry?: string | null;
  sourceChannel?: string | null;
  scale?: string | null;
  reason?: string;
  contactName?: string | null;
  contactTitle?: string | null;
  contactPhone?: string;
  province?: string;
  city?: string;
  district?: string | null;
  town?: string | null;
  address?: string | null;
  ownerUserId?: string;
  // 开票资料 (专票资料门的服务端校验字段; 草稿可缺, 空串提交后归一为 null)
  invoiceTitle?: string | null;
  invoiceTaxNo?: string | null;
  invoiceBankName?: string | null;
  invoiceBankAccount?: string | null;
  invoiceAddress?: string | null;
  invoicePhone?: string | null;
};

type Props = {
  mode: "create" | "edit";
  title: string;
  subtitle?: string;
  submitText: string;
  back: () => void;
  /** 编辑页传当前客户数据, 用于状态机下拉预填 / 高亮 */
  initialValues?: CustomerFormValues & { code?: string };
  onSubmit: (values: CustomerFormValues) => Promise<{
    ok: boolean;
    message?: string;
    errorCode?: unknown;
    details?: unknown;
  }>;
  children?: React.ReactNode;
};

export function CustomerForm(props: Props) {
  const { mode, title, subtitle, submitText, back, initialValues, onSubmit, children } = props;
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  // 负责人改派仅 ADMIN; 非 ADMIN 不显示编辑控件且提交时剥离 ownerUserId
  const isAdmin = (session?.user as { roleCode?: string } | undefined)?.roleCode === "ADMIN";
  // 当前负责人名称 (hooks 规则: 无条件调用; 无初始负责人时回落空串, RemoteEntitySelect 不渲染 fallback 项)
  const ownerFallbackLabel = useUserName(initialValues?.ownerUserId ?? null, "");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const formRef = useRef<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const initialRegionCodes = codesForDivisionLabels(
    [initialValues?.province, initialValues?.city, initialValues?.district, initialValues?.town],
    ZHEJIANG_DIVISIONS
  );
  const prevRegionLabelsRef = useRef<string[]>(
    labelsForDivisionCodes(ZHEJIANG_DIVISIONS, initialRegionCodes) ?? []
  );
  const customerType = useDict("CUSTOMER_TYPE");
  const industryDict = useDict("CUSTOMER_INDUSTRY");
  const sourceDict = useDict("CUSTOMER_SOURCE");
  const scaleDict = useDict("CUSTOMER_SCALE");
  const industryLabelMap = useDictLabelMap("CUSTOMER_INDUSTRY");
  const sourceLabelMap = useDictLabelMap("CUSTOMER_SOURCE");

  return (
    <Page compact>
      <PageHeader back={back} title={title} subtitle={subtitle} />
      {children}
      {!children && (
      <ProForm<CustomerFormValues & { region?: string[] }>
        formRef={formRef}
        layout="vertical"
        submitter={false}
        initialValues={initialValues ? { ...initialValues, region: initialRegionCodes } : { region: [] }}
        onValuesChange={(changed) => {
          if (!changed || typeof changed !== "object" || !("region" in changed)) return;
          const codes = Array.isArray(changed.region) ? (changed.region as string[]) : [];
          const labels = labelsForDivisionCodes(ZHEJIANG_DIVISIONS, codes) ?? [];
          const currentAddress = formRef.current?.getFieldValue?.("address") as string | undefined;
          const nextAddress = mergeRegionIntoAddress(currentAddress, prevRegionLabelsRef.current, labels);
          prevRegionLabelsRef.current = labels;
          formRef.current?.setFieldValue?.("address", nextAddress);
        }}
        onFinish={async (values) => {
          if (submitting) return false;
          const region = values.region;
          const labels = labelsForDivisionCodes(ZHEJIANG_DIVISIONS, region ?? []) ?? [];
          const rawValues = (formRef.current?.getFieldsValue?.(true) ?? {}) as Record<string, unknown>;
          const payload = buildCustomerFormPayload(values, rawValues, {
            isAdmin,
            province: labels[0] ?? "",
            city: labels[1] ?? "",
            district: labels[2] || undefined,
            town: labels[3] || undefined
          }) as unknown as CustomerFormValues;
          setSubmitting(true);
          try {
            const res = await onSubmit(payload);
            if (!res.ok) {
              applyApiFormError(formRef.current, res, (text) => void message.error(text), "保存客户失败");
              return false;
            }
            return true;
          } catch (e) {
            void message.error(e instanceof Error ? e.message : "网络异常，请稍后重试");
            return false;
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <FormCard headerHint={mode === "create" ? "标 * 为必填；字典项（类型、行业、来源、规模）请在「系统 → 字典与参数」维护" : undefined}>
          <FormSection title="客户基础信息" description="将用于合同、发票、报告等正式抬头，请确保与营业执照一致">
            <ProFormText
              name="name"
              label="客户全称"
              placeholder="如：杭州阿里巴巴有限公司（与营业执照保持一致）"
              rules={[
                { required: true, message: "请输入客户全称（与营业执照一致）" },
                { min: 2, max: 100 }
              ]}
              fieldProps={{ size: "large", maxLength: 100, showCount: true }}
            />
            <FormGrid columns={2}>
              <ProFormText
                name="shortName"
                label="简称"
                placeholder="列表中显示的简称，可空"
                fieldProps={{ size: "large", maxLength: 50, showCount: true }}
              />
              <ProFormText
                name="unifiedSocialCreditCode"
                label="统一社会信用代码"
                placeholder="18 位字符，选填（企业开票建议填写；自动清理空格与小写）"
                rules={[
                  {
                    validator: async (_, value) => {
                      if (!value) return;
                      if (!isValidCreditCode(String(value).trim().toUpperCase())) {
                        throw new Error("统一社会信用代码格式错误");
                      }
                    }
                  }
                ]}
                fieldProps={{
                  size: "large",
                  maxLength: 18,
                  onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
                    const normalized = e.currentTarget.value.trim().toUpperCase();
                    formRef.current?.setFieldValue?.("unifiedSocialCreditCode", normalized);
                  }
                }}
              />
            </FormGrid>
            {isAdmin && (
              <FormGrid columns={2}>
                <Form.Item
                  name="ownerUserId"
                  label="负责人"
                  tooltip="仅管理员可改派客户负责人；不选则默认当前登录人"
                >
                  <RemoteEntitySelect
                    entity="user"
                    fallbackLabel={ownerFallbackLabel || undefined}
                    placeholder={mode === "create" ? "默认当前登录人（可改派）" : "搜索员工改派负责人"}
                    size="large"
                  />
                </Form.Item>
              </FormGrid>
            )}
          </FormSection>

          <FormSection title="类型与规模" description={mode === "create" ? "类型、行业与规模用于客户分层和检索" : undefined}>
            <FormGrid columns={2}>
              <ProFormSelect
                name="customerType"
                label="客户类型"
                placeholder="请选择客户类型"
                options={customerType.map((d) => ({ value: d.code, label: d.label }))}
                rules={[{ required: true, message: "请选择客户类型（必填）" }]}
                fieldProps={{ size: "large" }}
              />
              <ProFormSelect
                name="scale"
                label="客户规模"
                placeholder="请选择客户规模（选填）"
                options={scaleDict.map((d) => ({ value: d.code, label: d.label }))}
                showSearch
                allowClear
                fieldProps={{ size: "large" }}
              />
              <CustomerDictSelect
                name="industry"
                label="行业"
                placeholder="请选择所属行业（选填）"
                options={industryDict.map((d) => ({ value: d.code, label: d.label }))}
                labelMap={industryLabelMap}
              />
              <CustomerDictSelect
                name="sourceChannel"
                label="客户来源"
                placeholder="请选择客户来源（选填）"
                options={sourceDict.map((d) => ({ value: d.code, label: d.label }))}
                labelMap={sourceLabelMap}
              />
            </FormGrid>

          </FormSection>

          <FormSection title="位置与联系" description="省、市必选；调整所在地只更新地址开头的区域名，保留已填门牌号">
            <FormGrid columns={2}>
              <Form.Item
                name="region"
                label="所在地"
                rules={[
                  {
                    validator: async (_, value: string[] | undefined) => {
                      const labels = labelsForDivisionCodes(ZHEJIANG_DIVISIONS, Array.isArray(value) ? value : []) ?? [];
                      if (!labels[0] || !labels[1]) throw new Error("请选择省和市（区级、镇街可选）");
                    }
                  }
                ]}
              >
                <LocationCascader options={ZHEJIANG_DIVISIONS} showSearch />
              </Form.Item>
              <ProFormTextArea
                name="address"
                label="详细地址"
                placeholder="级联选择后会自动填充区域名，可继续补充门牌号、楼层、房间号等"
                fieldProps={{ size: "large", maxLength: 200, showCount: true, autoSize: { minRows: 1, maxRows: 3 } }}
              />
            </FormGrid>
            <FormGrid columns={2}>
              <ProFormText
                name="contactName"
                label="联系人姓名"
                placeholder="如：王经理（选填）"
                fieldProps={{ size: "large", maxLength: 50 }}
              />
              <ProFormText
                name="contactTitle"
                label="联系人职务"
                placeholder="如：安全总监（选填）"
                fieldProps={{ size: "large", maxLength: 50 }}
              />
            </FormGrid>
            <ProFormText
              name="contactPhone"
              label="联系电话"
              placeholder="如：13800001111 或 0571-88886666"
              rules={[
                { required: true, message: "请输入联系电话（手机或座机）" },
                { pattern: /^\+?[\d][\d\-\s()]*$/, message: "电话号码格式不正确，请输入手机号或带区号的座机号" }
              ]}
              fieldProps={{ size: "large", maxLength: 20 }}
            />
          </FormSection>

          <FormSection title="开票资料" description="开具增值税专用发票前需补齐；草稿可缺，清空后按未填写保存">
            <FormGrid columns={2}>
              <ProFormText
                name="invoiceTitle"
                label="发票抬头"
                placeholder="默认为客户全称（选填）"
                rules={[{ max: 100 }]}
                fieldProps={{ size: "large", maxLength: 100 }}
              />
              <ProFormText
                name="invoiceTaxNo"
                label="纳税人识别号"
                placeholder="通常与统一社会信用代码一致（选填）"
                rules={[{ max: 30 }]}
                fieldProps={{
                  size: "large",
                  maxLength: 30,
                  onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
                    formRef.current?.setFieldValue?.("invoiceTaxNo", e.currentTarget.value.trim());
                  }
                }}
              />
              <ProFormText
                name="invoiceBankName"
                label="开户银行"
                placeholder="如：工商银行杭州武林支行（选填）"
                rules={[{ max: 50 }]}
                fieldProps={{ size: "large", maxLength: 50 }}
              />
              <ProFormText
                name="invoiceBankAccount"
                label="银行账号"
                placeholder="对公账户（选填）"
                rules={[{ max: 50 }]}
                fieldProps={{ size: "large", maxLength: 50 }}
              />
              <ProFormText
                name="invoiceAddress"
                label="注册地址"
                placeholder="营业执照注册地址（选填）"
                rules={[{ max: 200 }]}
                fieldProps={{ size: "large", maxLength: 200 }}
              />
              <ProFormText
                name="invoicePhone"
                label="开票电话"
                placeholder="如：0571-88886666（选填）"
                rules={[{ max: 20 }]}
                fieldProps={{
                  size: "large",
                  maxLength: 20,
                  onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
                    formRef.current?.setFieldValue?.("invoicePhone", e.currentTarget.value.trim());
                  }
                }}
              />
            </FormGrid>
          </FormSection>
        </FormCard>

        <SubmitBar
          loading={submitting}
          onSubmit={() => formRef.current?.submit()}
          onCancel={back}
          submitText={submitText}
        />
      </ProForm>
      )}
    </Page>
  );
}

// 在 ProForm 上下文内读取当前选中值: 若原值已停用不在启用下拉中, 追加 disabled 中文展示项保证回显与保存
function CustomerDictSelect(props: {
  name: "industry" | "sourceChannel";
  label: string;
  placeholder: string;
  options: Array<{ value: string; label: string }>;
  labelMap: Record<string, string>;
}) {
  const form = Form.useFormInstance<CustomerFormValues>();
  const currentValue = Form.useWatch(props.name, form);
  return (
    <ProFormSelect
      name={props.name}
      label={props.label}
      placeholder={props.placeholder}
      options={withInactiveCurrentOption(props.options, currentValue, props.labelMap)}
      showSearch
      allowClear
      fieldProps={{ size: "large" }}
    />
  );
}
