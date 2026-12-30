"use client";
import { App as AntdApp, Alert, Button, Drawer, Form, Input, InputNumber, Space, Switch, Tag } from "antd";
import { useEffect, useState } from "react";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { DICT_META } from "@/lib/dictionary/domain";
import type { DictRow } from "./DictTableView";
import { applyApiFormError } from "@/lib/client/form-error";

type Props = {
  open: boolean;
  dict: DictRow | null;
  onClose: () => void;
  onSaved: (category: string) => void;
};

export function DictEditDrawer({ open, dict, onClose, onSaved }: Props) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const { isMobile } = useResponsive();

  useEffect(() => {
    if (dict) {
      form.setFieldsValue({
        label: dict.label,
        sort: dict.sort,
        isActive: dict.isActive
      });
    }
  }, [dict, form]);

  const readonlyByCategory = dict ? (DICT_META[dict.category]?.readonly ?? false) : false;

  const handleClose = () => {
    form.resetFields();
    onClose();
  };

  async function onSubmit() {
    try {
      const v = await form.validateFields();
      if (!dict) return;
      if (typeof v.label === "string") v.label = v.label.trim();
      setSubmitting(true);
      const r = await fetch(`/api/dictionaries/${dict.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(v)
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || j.code !== 0) {
        applyApiFormError(form, j ?? { message: `请求失败（HTTP ${r.status}）` }, (text) => message.error(text), "保存字典项失败");
        return;
      }
      message.success("字典项已保存");
      onSaved(dict.category);
      onClose();
    } catch (e) {
      if (e && typeof e === "object" && "errorFields" in e) return;
      message.error(e instanceof Error ? e.message : "网络异常，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }

  // open=false 时:不渲染 Drawer (避免内部 Portal SSR/hydration mismatch),
  // 但渲染一个 hidden Form 元素保持 useForm connected (避免 antd 警告)
  if (!open) {
    return (
      <div style={{ display: "none" }} aria-hidden="true">
        <Form form={form} />
      </div>
    );
  }

  return (
    <Drawer
      title={dict ? `编辑 ${dict.code}` : "编辑"}
      open={open}
      onClose={handleClose}
      styles={{ wrapper: isMobile ? { width: "100%", maxWidth: 480 } : { width: 480 } }}
      extra={
        <Space>
          <Button onClick={handleClose}>取消</Button>
          <Button type="primary" onClick={onSubmit} loading={submitting} disabled={readonlyByCategory}>
            保存
          </Button>
        </Space>
      }
    >
      {dict ? (
        <>
          {readonlyByCategory ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              title="只读类目 · 不可在 UI 中编辑"
              description="该类目由系统枚举/状态机或同步脚本控制，此处仅供查看。"
            />
          ) : null}
          <Form layout="vertical" form={form} disabled={readonlyByCategory}>
            <Form.Item label="分类 & 代码">
              <Space size={4} wrap>
                <Tag color="blue">{dict.parentCode ? `${dict.parentCode}  ·  ` : ""}{dict.code.startsWith("REGION") ? "REGION" : ""}</Tag>
                <Tag>{dict.code}</Tag>
              </Space>
            </Form.Item>
            <Form.Item
              name="label"
              label="标签"
              rules={[{ required: true, max: 80 }]}
            >
              <Input maxLength={80} showCount />
            </Form.Item>
            <Form.Item name="sort" label="排序" rules={[{ type: "number", min: 0, max: 9999 }]}>
              <InputNumber min={0} max={9999} precision={0} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="isActive" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Form>
        </>
      ) : null}
    </Drawer>
  );
}
