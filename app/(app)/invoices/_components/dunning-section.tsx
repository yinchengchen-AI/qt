"use client";
import { useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import dayjs, { type Dayjs } from "dayjs";
import { ProCard } from "@ant-design/pro-components";
import { Alert, App as AntdApp, Button, DatePicker, Form, Input, Modal, Select, Table, Tag } from "antd";
import { PhoneOutlined } from "@ant-design/icons";
import { PageHeader } from "@/components/ui/page-header";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { DUNNING_STATUS_MAP, DUNNING_CHANNEL_MAP } from "@/lib/shared/enum-maps";
import { formatDate, formatDateTime } from "@/lib/shared/format";

type DunningItem = {
  id: string;
  invoiceId: string;
  status: string;
  channel: string;
  promisedDate: string | null;
  lastContactAt: string;
  remark: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
};

type FormValues = {
  status: string;
  channel: string;
  lastContactAt: Dayjs;
  promisedDate?: Dayjs | null;
  remark?: string;
};

const STATUS_COLORS: Record<string, string> = {
  CONTACTED: "blue",
  PROMISED: "green",
  DISPUTED: "orange",
  LEGAL: "red",
};

async function fetchDunning(url: string): Promise<DunningItem[]> {
  const r = await fetch(url, { credentials: "include" });
  const j = await r.json();
  if (!r.ok || j.code !== 0) throw new Error(j.message || "加载催收记录失败");
  return (j.data ?? []) as DunningItem[];
}

export function DunningSection({ invoiceId, contractOwnerId }: { invoiceId: string; contractOwnerId: string | null }) {
  const { message: msg } = AntdApp.useApp();
  const { data: session } = useSession();
  const roleCode = session?.user?.roleCode ?? "";
  const me = session?.user?.id;
  const isRestricted = roleCode === "SALES" || roleCode === "EXPERT";
  const hasPerm = hasPermissionInList(session?.user?.permissions, RESOURCE.PAYMENT, ACTION.CREATE);
  const canCreate = hasPerm && (!isRestricted || (contractOwnerId != null && contractOwnerId === me));

  const url = `/api/invoices/${invoiceId}/dunning`;
  const { data, error, isLoading, mutate } = useSWR<DunningItem[]>(url, fetchDunning);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [form] = Form.useForm<FormValues>();
  const rows = data ?? [];

  const openModal = () => {
    setSubmitError(null);
    setOpen(true);
    form.resetFields();
    form.setFieldsValue({ status: "CONTACTED", channel: "PHONE", lastContactAt: dayjs(), promisedDate: undefined, remark: "" });
  };

  const submit = async () => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          status: values.status,
          channel: values.channel,
          lastContactAt: values.lastContactAt ? values.lastContactAt.toISOString() : new Date().toISOString(),
          promisedDate: values.promisedDate ? values.promisedDate.format("YYYY-MM-DD") : null,
          remark: values.remark?.trim() || null,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.code !== 0) throw new Error(j.message || "保存催收跟进失败");
      msg.success("催收跟进已登记");
      setOpen(false);
      form.resetFields();
      await mutate();
    } catch (e) {
      setSubmitError((e as Error).message || "保存失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <PageHeader
        level="section"
        title={`催收跟进记录 (${rows.length})`}
        actions={canCreate ? <Button type="primary" size="small" icon={<PhoneOutlined />} onClick={openModal}>登记催收跟进</Button> : undefined}
      />
      <ProCard>
        {error ? (
          <Alert type="error" showIcon title="催收记录加载失败" description={(error as Error).message} />
        ) : (
          <Table<DunningItem>
            rowKey="id"
            size="small"
            loading={isLoading}
            dataSource={rows}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: "max-content" }}
            locale={{ emptyText: "暂无催收跟进记录" }}
            columns={[
              { title: "最近联系时间", dataIndex: "lastContactAt", width: 170, render: (v: string) => formatDateTime(v) },
              {
                title: "催收状态",
                dataIndex: "status",
                width: 110,
                render: (v: string) => <Tag color={STATUS_COLORS[v] ?? "default"}>{DUNNING_STATUS_MAP[v] ?? v}</Tag>,
              },
              { title: "渠道", dataIndex: "channel", width: 100, render: (v: string) => DUNNING_CHANNEL_MAP[v] ?? v },
              { title: "承诺付款日", dataIndex: "promisedDate", width: 130, render: (v: string | null) => (v ? formatDate(v) : "—") },
              { title: "跟进人", dataIndex: "actorName", width: 110, render: (v: string | null, r) => v || r.actorId },
              { title: "跟进备注", dataIndex: "remark", render: (v: string | null) => v || "—" },
            ]}
          />
        )}
      </ProCard>
      <Modal
        title="登记催收跟进"
        open={open}
        onOk={() => void submit()}
        onCancel={() => { if (!submitting) setOpen(false); }}
        okText="保存跟进"
        cancelText="取消"
        confirmLoading={submitting}
        destroyOnHidden
      >
        {submitError ? <Alert type="error" showIcon style={{ marginBottom: 12 }} title={submitError} /> : null}
        <Form form={form} layout="vertical" initialValues={{ status: "CONTACTED", channel: "PHONE", lastContactAt: dayjs() }}>
          <Form.Item name="status" label="催收状态" rules={[{ required: true, message: "请选择催收状态" }]}>
            <Select options={Object.entries(DUNNING_STATUS_MAP).map(([value, label]) => ({ value, label }))} />
          </Form.Item>
          <Form.Item name="channel" label="跟进渠道" rules={[{ required: true, message: "请选择跟进渠道" }]}>
            <Select options={Object.entries(DUNNING_CHANNEL_MAP).map(([value, label]) => ({ value, label }))} />
          </Form.Item>
          <Form.Item name="lastContactAt" label="最近联系时间" rules={[{ required: true, message: "请选择联系时间" }]}>
            <DatePicker showTime format="YYYY-MM-DD HH:mm" style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name="promisedDate" label="承诺付款日期（选填）">
            <DatePicker format="YYYY-MM-DD" style={{ width: "100%" }} allowClear />
          </Form.Item>
          <Form.Item name="remark" label="跟进备注（选填）">
            <Input.TextArea rows={3} maxLength={1000} placeholder="记录沟通结果、客户承诺或争议点" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
