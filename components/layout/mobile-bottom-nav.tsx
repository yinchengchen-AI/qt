"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Badge } from "antd";
import {
  AppstoreOutlined,
  AuditOutlined,
  BellOutlined,
  FileTextOutlined,
  PayCircleOutlined,
  ProfileOutlined,
  UserOutlined
} from "@ant-design/icons";
import {
  getActiveMobileNavKey,
  getMobileNavItems,
  type MobileNavIconKey,
} from "@/lib/layout/mobile-nav";

const ICONS: Record<MobileNavIconKey, ReactNode> = {
  dashboard: <AppstoreOutlined />,
  contract: <FileTextOutlined />,
  workbench: <UserOutlined />,
  message: <BellOutlined />,
  invoice: <ProfileOutlined />,
  payment: <PayCircleOutlined />,
  reconciliation: <AuditOutlined />,
};

/** 移动端底部固定导航 (Phase 5, spec §8.3); 仅手机断点渲染, 桌面/平板由侧边栏承担 */
export function MobileBottomNav({ unreadMessages = 0, roleCode, permissions }: {
  unreadMessages?: number;
  roleCode?: string | null;
  permissions?: unknown;
}) {
  const pathname = usePathname();
  const items = getMobileNavItems({ roleCode, permissions });
  const activeKey = getActiveMobileNavKey(pathname, items);
  return (
    <nav
      aria-label="底部导航"
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 20,
        display: "flex",
        background: "#fff",
        borderTop: "1px solid rgba(0,0,0,0.08)",
        paddingBottom: "env(safe-area-inset-bottom)"
      }}
    >
      {items.map((item) => {
        const isActive = activeKey === item.key;
        const color = isActive ? "#1677ff" : "rgba(0,0,0,0.55)";
        return (
          <Link
            key={item.key}
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              padding: "6px 0 4px",
              color,
              fontSize: 10,
              gap: 2,
              whiteSpace: "nowrap"
            }}
          >
            <span style={{ fontSize: 20, lineHeight: 1 }}>
              {item.href === "/messages" ? <Badge count={unreadMessages} size="small">{ICONS[item.iconKey]}</Badge> : ICONS[item.iconKey]}
            </span>
            <span style={{ maxWidth: "100%", lineHeight: 1.4 }}>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
