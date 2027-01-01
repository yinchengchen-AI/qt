"use client";

import { useState } from "react";
import { App as AntdApp, Button, Modal, Space, Tag, Typography } from "antd";
import { PlayCircleOutlined } from "@ant-design/icons";

type Props = {
  open: boolean;
  year: number;
  userName: string;
  onLater: () => void;
  onWatch: () => void;
  onOptOut: () => Promise<void>;
};

export function AnnualReviewPrompt({ open, year, userName, onLater, onWatch, onOptOut }: Props) {
  const { message } = AntdApp.useApp();
  const [optingOut, setOptingOut] = useState(false);

  const handleOptOut = async () => {
    if (optingOut) return;
    setOptingOut(true);
    try {
      await onOptOut();
      onLater();
    } catch (error) {
      void message.error((error as Error).message || "设置失败，请稍后再试");
    } finally {
      setOptingOut(false);
    }
  };

  return (
    <Modal
      open={open}
      centered
      width="min(520px, calc(100vw - 24px))"
      onCancel={onLater}
      mask={{ closable: true }}
      destroyOnHidden
      footer={
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <Button
            type="link"
            style={{ paddingLeft: 0 }}
            loading={optingOut}
            onClick={() => void handleOptOut()}
            aria-label="本年不再提醒"
          >
            本年不再提醒
          </Button>
          <Space wrap>
            <Button onClick={onLater} aria-label="稍后看">
              稍后看
            </Button>
            <Button type="primary" icon={<PlayCircleOutlined />} onClick={onWatch} aria-label="立即观看">
              立即观看
            </Button>
          </Space>
        </div>
      }
      title={
        <Space size={8} wrap>
          <Tag color="gold" style={{ marginInlineEnd: 0 }}>年度专题</Tag>
          <span>{year} 年度经营回顾已上线</span>
        </Space>
      }
    >
      <div
        style={{
          background: "#081321",
          color: "#f5f7fa",
          border: "1px solid rgba(229, 184, 92, 0.35)",
          borderRadius: 8,
          padding: "22px 20px",
          marginBottom: 16
        }}
      >
        <div style={{ fontSize: 12, color: "#e5b85c", letterSpacing: 0, marginBottom: 8 }}>
          ANNUAL REVIEW · 年度经营答卷
        </div>
        <div style={{ fontSize: 40, lineHeight: 1.15, fontWeight: 700, color: "#f3d28a", letterSpacing: 0, fontVariantNumeric: "tabular-nums" }}>
          {year}
        </div>
        <div style={{ marginTop: 10, fontSize: 14, lineHeight: 1.6, color: "#e6edf5", wordBreak: "break-word" }}>
          {userName}，邀你回看这一年的高光与沉淀。
        </div>
        <div style={{ marginTop: 6, fontSize: 12, color: "#a9b7c9" }}>
          {year}.01.01 – {year}.12.31 · 全公司业绩口径
        </div>
      </div>
      <Typography.Paragraph style={{ marginBottom: 8, fontSize: 14, lineHeight: 1.7 }}>
        从签约、开票、回款到客户、团队与区域足迹，约 2 分钟看懂这一年的经营答卷。
      </Typography.Paragraph>
      <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: 1.6 }}>
        1 月内每次新登录提醒一次；完整看到结尾或选择“本年不再提醒”后，今年不再自动弹出。随时可从年度总结页或头像菜单重看。
      </Typography.Text>
    </Modal>
  );
}
