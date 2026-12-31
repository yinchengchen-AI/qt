"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { App as AntdApp, DatePicker, Form, Input, InputNumber, Modal, Select, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { toIsoDateTime } from "@/lib/shared/format";
import { TAX_RATE_OPTIONS, TAX_RATE_LABELS } from "@/lib/validators/_shared";
import { useDict } from "@/lib/client/dict-client";
import { applyApiFormError } from "@/lib/client/form-error";

const { Text } = Typography;

const PAYMENT_METHOD_OPTIONS = [
  { value: "LUMP_SUM", label: "一次性" },
  { value: "BY_PHASE", label: "按阶段" },
  { value: "BY_MONTH", label: "按月" },
  { value: "BY_QUARTER", label: "按季" }
];

type SourceContract = {
  id: string;
  contractNo: string;
  customerId: string;
  customerName: string;
  title: string;
  serviceType: string;
  signDate: string;
  startDate: string;
  endDate: string;
  totalAmount: string;
  taxRate: string;
  paymentMethod: string;
  remark: string | null;
};

type FormValues = {
  contractNo: string;
  title: string;
  signDate: Dayjs;
  startDate: Dayjs;
  endDate: Dayjs;
  totalAmount: number;
  paymentMethod: string;
  serviceType: string;
  taxRate: number;
  remark?: string;
};

const fetcher = async <T,>(url: string): Promise<T> => {
  const res = await fetch(url, { credentials: "include" });
  const j = await res.json();
  if (j.code !== 0) throw new Error(j.message);
  return j.data as T;
};

type Props = {
  /** 源合同 id; null = 不打开 */
  sourceContractId: string | null;
  onClose: () => void;
  /** 创建成功后回调 (父组件刷新待办/列表) */
  onSuccess: (newContractId: string) => void;
};

/** 续签 Modal: 预填源合同关键字段, 日期默认 原 endDate+1 起同跨度, 走正常 DRAFT 创建流程 (不绕过审批) */
export function RenewalModal({ sourceContractId, onClose, onSuccess }: Props) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const serviceTypeDict = useDict("SERVICE_TYPE");
  const { data: source, isLoading } = useSWR<SourceContract>(
    sourceContractId ? `/api/contracts/${sourceContractId}` : null,
    fetcher
  );

  // 源合同加载完成后预填表单 (initialValues 一次性, 用 setFieldsValue 跟随异步数据)
  useEffect(() => {
    if (!source) return;
    const srcStart = dayjs(source.startDate);
    const srcEnd = dayjs(source.endDate);
    const spanDays = Math.max(1, srcEnd.diff(srcStart, "day"));
    const newStart = srcEnd.add(1, "day");
    form.setFieldsValue({
      contractNo: "",
      title: `${source.title}（续签）`,
      signDate: dayjs(),
      startDate: newStart,
      endDate: newStart.add(spanDays, "day"),
      totalAmount: Number(source.totalAmount),
      paymentMethod: source.paymentMethod,
      serviceType: source.serviceType,
      taxRate: Number(source.taxRate),
      remark: source.remark ?? undefined
    });
  }, [source, form]);

  const submit = async () => {
    if (submitting || !source) return;
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    try {
    const res = await fetch("/api/contracts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        customerId: source.customerId,
        contractNo: values.contractNo.trim(),
        title: values.title,
        serviceType: values.serviceType,
        signDate: toIsoDateTime(values.signDate),
        startDate: toIsoDateTime(values.startDate),
        endDate: toIsoDateTime(values.endDate),
        totalAmount: values.totalAmount,
        taxRate: values.taxRate,
        paymentMethod: values.paymentMethod,
        remark: values.remark ?? null,
        renewedFromId: source.id
      })
    });
    const j = await res.json();
    if (j.code !== 0) {
      applyApiFormError(form, j, (text) => void message.error(text), "创建续签合同失败");
      return;
    }
    message.success(j.data?.status === "ACTIVE" ? "续签合同已创建并自动生效" : "续签合同已创建（草稿）");
    onSuccess(j.data.id as string);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "网络异常，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={`续签合同（源：${source?.contractNo ?? "…"}）`}
      open={sourceContractId !== null}
      onCancel={onClose}
      onOk={submit}
      okText="创建续签"
      cancelText="取消"
      confirmLoading={submitting}
      okButtonProps={{ disabled: isLoading || !source || submitting }}
      width={560}
      destroyOnHidden
    >
      {isLoading || !source ? (
        <Text type="secondary">加载源合同…</Text>
      ) : (
        <>
          <Text type="secondary" style={{ fontSize: 12 }}>
            客户与服务类型沿源合同：{source.customerName}；新合同保存后为草稿，补传附件后自动发布，源合同按自身规则完结
          </Text>
          <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
            <Form.Item
              name="contractNo"
              label="新合同编号"
              rules={[{ required: true, message: "请填写新合同编号" }, { max: 50 }]}
            >
              <Input placeholder="手工录入, 不可与现有合同重复" />
            </Form.Item>
            <Form.Item name="title" label="合同标题" rules={[{ required: true, min: 2, message: "至少 2 个字符" }]}>
              <Input maxLength={200} />
            </Form.Item>
            <Form.Item name="signDate" label="签订日" rules={[{ required: true }]}>
              <DatePicker style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="startDate" label="开始日期" rules={[{ required: true, message: "请选择开始日期" }]}>
              <DatePicker style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item
              name="endDate"
              label="结束日期"
              dependencies={["startDate"]}
              rules={[
                { required: true, message: "请选择结束日期" },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    const start = getFieldValue("startDate");
                    if (!value || !start) return Promise.resolve();
                    if (dayjs(value).valueOf() <= dayjs(start).valueOf()) {
                      return Promise.reject(new Error("结束日期必须晚于开始日期"));
                    }
                    return Promise.resolve();
                  }
                })
              ]}
            >
              <DatePicker style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="serviceType" label="服务类型" rules={[{ required: true, message: "请选择服务类型" }]}>
              <Select
                showSearch
                optionFilterProp="label"
                options={serviceTypeDict.map((d) => ({ value: d.code, label: d.label }))}
              />
            </Form.Item>
            <Form.Item name="taxRate" label="税率" rules={[{ required: true, message: "请选择税率" }]}>
              <Select options={TAX_RATE_OPTIONS.map((v, i) => ({ value: v, label: TAX_RATE_LABELS[i] }))} />
            </Form.Item>
            <Form.Item name="totalAmount" label="合同总额（元）" rules={[{ required: true, message: "请填写金额" }]}>
              <InputNumber min={0.01} precision={2} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="paymentMethod" label="付款方式" rules={[{ required: true }]}>
              <Select options={PAYMENT_METHOD_OPTIONS} />
            </Form.Item>
            <Form.Item name="remark" label="备注">
              <Input.TextArea rows={2} maxLength={500} />
            </Form.Item>
          </Form>
        </>
      )}
    </Modal>
  );
}
