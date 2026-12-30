"use client";

import { useState } from "react";
import { App as AntdApp, Button, Card, Form, Input, Space, Typography } from "antd";
import { LockOutlined, LogoutOutlined } from "@ant-design/icons";
import { signOut } from "next-auth/react";
import { passwordFieldRule } from "@/lib/validators/password";
import { applyApiFormError } from "@/lib/client/form-error";

type FormValues = {
  currentPassword: string;
  newPassword: string;
  confirm: string;
};

export function ChangePasswordClient({ name, employeeNo }: { name: string; employeeNo: string }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm<FormValues>();
  const [loading, setLoading] = useState(false);

  async function handleFinish(values: FormValues) {
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetch("/api/auth/password-change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          currentPassword: values.currentPassword,
          newPassword: values.newPassword
        })
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || j.code !== 0) {
        applyApiFormError(form, j ?? { message: `请求失败（HTTP ${res.status}）` }, (text) => message.error(text), "密码修改失败");
        return;
      }

      message.success("密码已更新，请使用新密码重新登录");
      try {
        await signOut({ redirect: false });
      } finally {
        window.location.replace("/login?passwordChanged=1");
      }
    } catch {
      message.error("网络异常，请稍后重试");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "var(--qt-bg, #f5f6f8)"
      }}
    >
      <Card style={{ width: "100%", maxWidth: 440 }} styles={{ body: { padding: 32 } }}>
        <Space orientation="vertical" size={4} style={{ width: "100%", marginBottom: 24 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>修改登录密码</Typography.Title>
          <Typography.Text type="secondary">
            当前账号：{name}（{employeeNo}）
          </Typography.Text>
        </Space>

        <Form<FormValues>
          form={form}
          layout="vertical"
          requiredMark={false}
          onFinish={handleFinish}
        >
          <Form.Item
            label="当前密码"
            name="currentPassword"
            rules={[{ required: true, message: "请输入当前密码（初始密码或管理员重置后的密码）" }]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder="请输入当前使用的密码"
              autoComplete="current-password"
            />
          </Form.Item>
          <Form.Item
            label="新密码"
            name="newPassword"
            extra="至少 8 个字符，编码后不超过 72 字节（约 24 个汉字或 72 个英文字符）"
            rules={[passwordFieldRule()]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder="设置新密码"
              autoComplete="new-password"
            />
          </Form.Item>
          <Form.Item
            label="确认新密码"
            name="confirm"
            dependencies={["newPassword"]}
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue("newPassword") === value) return Promise.resolve();
                  return Promise.reject(new Error("两次输入的密码不一致"));
                }
              })
            ]}
          >
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder="再次输入新密码"
              autoComplete="new-password"
            />
          </Form.Item>
          <Form.Item style={{ marginBottom: 8, marginTop: 24 }}>
            <Button type="primary" htmlType="submit" size="large" block loading={loading}>
              更新密码并重新登录
            </Button>
          </Form.Item>
        </Form>

        <div style={{ textAlign: "center" }}>
          <Button
            type="link"
            icon={<LogoutOutlined />}
            onClick={() => void signOut({ callbackUrl: "/login" })}
          >
            退出当前账号
          </Button>
        </div>
      </Card>
    </main>
  );
}
