
"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useUnreadCount } from "@/lib/message/unread";
import { useMessageRealtime } from "@/lib/client/use-message-realtime";
import { NotificationDrawer } from "@/components/layout/notification-drawer";
import { MobileBottomNav } from "@/components/layout/mobile-bottom-nav";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import useSWR from "swr";
import {
  Layout,
  Menu,
  Avatar,
  Dropdown,
  Badge,
  Drawer,
  Tag,
  Typography,
  theme,
  type MenuProps
} from "antd";
import {
  LogoutOutlined,
  BellOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  UserOutlined,
  DownOutlined,
  FileTextOutlined,
  PlayCircleOutlined,
} from "@ant-design/icons";
import type { RoleCode } from "@/lib/types/enums";
import { ACTION, RESOURCE, hasPermissionInList, type Action, type Resource } from "@/lib/shared/permissions";
import { MENU, filterMenu, findSelectedKey, type MenuItem } from "./menu-config";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { ROLE_LABEL } from "@/lib/shared/status";
import { ReleasePopup, type ReleasePopupData } from "@/components/layout/release-popup";
import { GlobalSearch } from "@/components/layout/global-search";
import { RouteHistoryTracker } from "@/components/layout/route-history-tracker";
import { AnnualReviewPrompt } from "@/components/layout/annual-review-prompt";
import { fetchApiData } from "@/lib/client/fetch-api";
import { postAnnualReviewState } from "@/lib/client/annual-review-client";
import { maxAnnualReviewYear } from "@/lib/annual-review/campaign";
import type { AnnualReviewPromptData } from "@/lib/types/annual-review";

const { Sider, Header, Content } = Layout;
const { Text } = Typography;

type Props = {
  user: {
    id: string;
    employeeNo: string;
    name: string;
    roleCode: RoleCode;
    permissions: { resource: Resource; actions: Action[] }[];
  };
  children: React.ReactNode;
};

function toAntdMenu(items: MenuItem[]): MenuProps["items"] {
  return items.map((item) => {
    const label =
      item.children && item.children.length > 0 ? (
        item.name
      ) : (
        <Link href={item.path}>{item.name}</Link>
      );
    const node: NonNullable<MenuProps["items"]>[number] = {
      key: item.children?.length ? `${item.path}__group` : item.path,
      icon: item.icon as React.ReactNode,
      label
    };
    if (item.children?.length) {
      (node as { children?: NonNullable<MenuProps["items"]>[number][] }).children =
        item.children.map((c) => ({
          key: c.path,
          label: <Link href={c.path}>{c.name}</Link>
        }));
    }
    return node;
  });
}

export function DashboardShell({ user, children }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const { token } = theme.useToken();
  const { isMobile, isPhone, md } = useResponsive();
  const [collapsed, setCollapsed] = useState(false);
  // 父分组展开状态(controlled, 手风琴: 仅同时打开一个父分组)
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  const unread = useUnreadCount();
  const [navOpen, setNavOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // 应用更新弹窗:登录后若有未读的 AppRelease 弹出
  // (release=null + open=false 表示没有未读 / 已关闭)
  const [pendingRelease, setPendingRelease] = useState<ReleasePopupData | null>(null);
  const [releasePopupOpen, setReleasePopupOpen] = useState(false);
  // 年度经营回顾邀请：优先于 AppRelease 弹窗展示，避免两个 Modal 叠加
  const canViewAnnualReview = hasPermissionInList(user.permissions, RESOURCE.STATISTICS, ACTION.READ);
  const hasAppReleaseRead = hasPermissionInList(user.permissions, RESOURCE.APP_RELEASE, ACTION.READ);
  const {
    data: annualPrompt,
    error: annualPromptError,
    mutate: mutateAnnualPrompt
  } = useSWR<AnnualReviewPromptData>(
    canViewAnnualReview ? "/api/annual-review/prompt" : null,
    (url: string) => fetchApiData<AnnualReviewPromptData>(url),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );
  const annualPromptSettled = !canViewAnnualReview || annualPrompt !== undefined || annualPromptError !== undefined;
  const [annualPromptDismissed, setAnnualPromptDismissed] = useState(false);
  const releaseCheckStartedRef = useRef(false);
  const navigatingToReviewRef = useRef(false);
  const isAnnualReviewRoute = pathname.startsWith("/annual-review/");
  // 派生展示状态：数据到达与开弹窗在同一帧生效，避免与 ReleasePopup 的 effect 抢跑/取消竞争
  const annualPromptOpen = Boolean(
    annualPrompt?.shouldPrompt && !annualPromptDismissed && !isAnnualReviewRoute
  );
  const annualReviewMenuYear = annualPrompt?.reviewYear ?? maxAnnualReviewYear();
  const annualMenuHighlight = Boolean(
    annualPrompt?.showMenuEntry && !annualPrompt.state.completedAt && !annualPrompt.state.optOut
  );

  const { key: selectedKey, open: defaultOpen } = useMemo(
    () => findSelectedKey(pathname),
    [pathname]
  );

  // 根据当前用户的权限矩阵过滤菜单项,无权限的项(包括父组下全无可见子项的组)不渲染
  const visibleMenu = useMemo(() => filterMenu(MENU, user.permissions), [user.permissions]);

  // 移动端在 body 上挂 .qt-touch 标记,样式 hook 用来收紧菜单交互与按钮尺寸
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.body.classList.toggle("qt-touch", isMobile);
    return () => {
      document.body.classList.remove("qt-touch");
    };
  }, [isMobile]);


  // 路由变化时,把当前页所在父分组纳入 openKeys
  useEffect(() => {
    if (defaultOpen.length === 0) return;
    setOpenKeys((prev) => {
      const missing = defaultOpen.filter((k) => !prev.includes(k));
      if (missing.length === 0) return prev;
      return defaultOpen;
    });
  }, [defaultOpen]);

  // 移动端路由切换时自动关闭导航 Drawer
  useEffect(() => {
    if (isMobile) setNavOpen(false);
  }, [pathname, isMobile]);

  const handleOpenChange = (keys: string[]) => {
    // 手风琴: 仅保留最新打开的那一个;关闭操作照常放行
    const newlyOpened = keys.filter((k) => !openKeys.includes(k));
    setOpenKeys(newlyOpened.length > 0 ? newlyOpened : keys);
  };

  // 全局唯一 SSE 协调器: 未读红点 + 已挂载消息列表缓存同步 (页面与抽屉共用)。
  useMessageRealtime();

  // 拉取"未读首发"AppRelease,登录后弹窗（年度回顾邀请关闭后或无邀请时才弹）：
  //  - 仅检查一次（releaseCheckStartedRef 防切页重开，本 layout 在路由间复用）
  //  - 静默失败:接口 500/超时不能让 layout 整个崩;忽略即可
  useEffect(() => {
    if (releaseCheckStartedRef.current) return;
    if (!annualPromptSettled || annualPromptOpen) return;
    if (isAnnualReviewRoute) {
      if (navigatingToReviewRef.current) releaseCheckStartedRef.current = true;
      return;
    }
    releaseCheckStartedRef.current = true;
    if (!hasAppReleaseRead) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch("/api/app-releases/latest", { credentials: "include" });
        const j = await r.json();
        if (cancelled) return;
        if (j.code === 0 && j.data?.release) {
          setPendingRelease(j.data.release);
          setReleasePopupOpen(true);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [annualPromptSettled, annualPromptOpen, hasAppReleaseRead, isAnnualReviewRoute]);

  const { data: releaseLatest, mutate: mutateReleaseLatest } = useSWR<{
    code: number;
    data?: { totalPublished?: number; totalRead?: number };
  }>(
    user.permissions.some((p) => p.resource === RESOURCE.APP_RELEASE && p.actions.includes(ACTION.READ))
      ? "/api/app-releases/latest"
      : null,
    async (url: string) => {
      const r = await fetch(url, { credentials: "include" });
      return r.json();
    }
  );
  const releaseUnread =
    releaseLatest?.code === 0 && releaseLatest.data
      ? Math.max(0, (releaseLatest.data.totalPublished ?? 0) - (releaseLatest.data.totalRead ?? 0))
      : 0;

  const userMenu: MenuProps["items"] = [
    {
      key: "role",
      label: (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {ROLE_LABEL[user.roleCode] ?? user.roleCode} · {user.employeeNo}
        </Text>
      ),
      disabled: true
    },
    { type: "divider" },
    ...(canViewAnnualReview
      ? [
          {
            key: "annual-review",
            icon: <PlayCircleOutlined />,
            label: (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 148, justifyContent: "space-between" }}>
                <span>{annualReviewMenuYear} 年度回顾</span>
                {annualMenuHighlight ? <Tag color="gold" style={{ marginInlineEnd: 0 }}>1月专题</Tag> : null}
              </span>
            ),
            onClick: () => {
              navigatingToReviewRef.current = true;
              router.push(`/annual-review/${annualReviewMenuYear}`);
            }
          }
        ]
      : []),
    {
      key: "releases",
      icon: <FileTextOutlined />,
      label: (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 120, justifyContent: "space-between" }}>
          <span>更新日志</span>
          {releaseUnread > 0 ? <Badge count={releaseUnread} size="small" /> : null}
        </span>
      ),
      onClick: () => {
        void mutateReleaseLatest();
        router.push("/releases");
      }
    },
    {
      key: "logout",
      icon: <LogoutOutlined />,
      label: "退出登录",
      onClick: async () => {
        await signOut({ redirect: false });
        router.push("/login");
      }
    }
  ];

  // 桌面端 Sider 节点;移动端不渲染,改用下方 Drawer
  const siderNode = (
    <Sider
      width={232}
      collapsedWidth={64}
      collapsed={collapsed}
      trigger={null}
      style={{
        position: "sticky",
        top: 0,
        height: "100vh",
        borderRight: `1px solid ${token.colorSplit}`,
        background: token.colorBgContainer
      }}
    >
      <div
        style={{
          height: 64,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderBottom: `1px solid ${token.colorSplit}`,
          overflow: "hidden",
          flexShrink: 0
        }}
      >
        {collapsed ? (
          <span
            aria-label="企泰安全"
            style={{
              width: 36,
              height: 36,
              borderRadius: 8,
              background: "linear-gradient(135deg, #0A1C33 0%, #142E63 100%)",
              color: "#ffffff",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: "0.02em"
            }}
          >
            企
          </span>
        ) : (
          <Link
            href="/dashboard"
            aria-label="企泰安全"
            style={{
              textDecoration: "none",
              color: token.colorText,
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: "0.12em"
            }}
          >
            企泰安全
          </Link>
        )}
      </div>

      <Menu
        mode="inline"
        selectedKeys={[selectedKey]}
        openKeys={openKeys}
        onOpenChange={handleOpenChange}
        items={toAntdMenu(visibleMenu)}
        style={{ borderInlineEnd: 0, paddingTop: 8 }}
        onClick={(e) => {
          if (typeof e.key === "string" && e.key.startsWith("/")) router.push(e.key);
        }}
      />

    </Sider>
  );

  // 移动端导航 Drawer 共用一份 Menu
  const mobileMenu = (
    <Menu
      mode="inline"
      selectedKeys={[selectedKey]}
      openKeys={openKeys}
      onOpenChange={handleOpenChange}
      items={toAntdMenu(visibleMenu)}
      style={{ borderInlineEnd: 0 }}
      onClick={(e) => {
        if (typeof e.key === "string" && e.key.startsWith("/")) {
          setNavOpen(false);
          router.push(e.key);
        }
      }}
    />
  );

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Suspense fallback={null}>
        <RouteHistoryTracker />
      </Suspense>
      {/* 桌面端 Sider: >=md 显示 */}
      {md && siderNode}

      {/* 移动端导航 Drawer */}
      {!md && (
        <Drawer
          placement="left"
          open={navOpen}
          onClose={() => setNavOpen(false)}
          styles={{
            wrapper: { width: typeof window !== "undefined" ? Math.min(320, window.innerWidth * 0.85) : 320 },
            body: { padding: 0 },
            header: { display: "none" }
          }}
          rootClassName="qt-nav-drawer"
          // 物理返回键 / Esc 关闭交给 Antd 默认行为
        >
          <div
            style={{
              height: 64,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderBottom: `1px solid ${token.colorSplit}`,
              fontSize: 18,
              fontWeight: 700,
              letterSpacing: "0.12em"
            }}
          >
            企泰安全
          </div>
          {mobileMenu}
        </Drawer>
      )}

      <Layout style={{ background: token.colorBgLayout }}>
        <Header
          style={{
            position: "sticky",
            top: 0,
            zIndex: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: isMobile ? "0 8px 0 4px" : "0 20px 0 8px",
            background: token.colorBgContainer,
            borderBottom: `1px solid ${token.colorSplit}`,
            // iOS 安全区适配
            paddingTop: isMobile ? "env(safe-area-inset-top)" : undefined,
            height: isMobile ? 56 : 64
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: isMobile ? 8 : 12,
              minWidth: 0,
              flex: 1
            }}
          >
            {isMobile ? (
              <button
                type="button"
                onClick={() => setNavOpen(true)}
                aria-label="打开导航"
                title="打开导航"
                style={{
                  background: "transparent",
                  border: "none",
                  padding: 8,
                  cursor: "pointer",
                  color: token.colorTextSecondary,
                  fontSize: 18,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 6,
                  minWidth: 40,
                  minHeight: 40
                }}
              >
                <MenuUnfoldOutlined />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setCollapsed((c) => !c)}
                aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
                title={collapsed ? "展开侧栏" : "收起侧栏"}
                style={{
                  background: "transparent",
                  border: "none",
                  padding: 6,
                  cursor: "pointer",
                  color: token.colorTextSecondary,
                  fontSize: 16,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 6,
                  transition: "background-color 160ms"
                }}
              >
                {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              </button>
            )}
            {!isPhone && (
              <span
                aria-hidden="true"
                style={{
                  width: 1,
                  height: 20,
                  background: token.colorSplit,
                  flexShrink: 0
                }}
              />
            )}
            <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <Crumbs pathname={pathname} compact={isPhone} />
            </div>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: isMobile ? 4 : 16, flexShrink: 0 }}>
            <Badge count={unread} overflowCount={99} size="small" offset={[-2, 2]}>
              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label="消息"
                style={{
                  background: "transparent",
                  border: "none",
                  padding: 6,
                  cursor: "pointer",
                  color: token.colorTextSecondary,
                  fontSize: 16,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minWidth: 40,
                  minHeight: 40,
                  borderRadius: 6
                }}
              >
                <BellOutlined />
              </button>
            </Badge>

            <Dropdown menu={{ items: userMenu }} trigger={["click"]} placement="bottomRight">
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: isPhone ? 0 : 8,
                  cursor: "pointer",
                  padding: "4px 6px",
                  borderRadius: 6,
                  transition: "background-color 160ms"
                }}
              >
                <Avatar size={isMobile ? 28 : 28} icon={<UserOutlined />} style={{ background: token.colorPrimary }}>
                  {user.name?.[0]}
                </Avatar>
                {!isPhone && (
                  <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.2 }}>
                    <Text style={{ fontSize: 13 }}>{user.name}</Text>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {ROLE_LABEL[user.roleCode] ?? user.roleCode}
                    </Text>
                  </span>
                )}
                {!isMobile && <DownOutlined style={{ fontSize: 10, color: token.colorTextTertiary }} />}
              </span>
            </Dropdown>
          </div>
        </Header>

        <Content
          key={pathname}
          className="app-anim-in"
          style={{
            padding: 0,
            minHeight: isMobile ? "calc(100vh - 56px)" : "calc(100vh - 64px)",
            // 手机端底部固定导航占位 (nav ~54px + safe-area)
            paddingBottom: isPhone ? 64 : 0
          }}
        >
          {/* 聚合搜索条: sticky 吸附在 Header 下方, 随页面滚动保持可见;
              zIndex 低于 Header(10), 内容从其下方滚过 */}
          <div
            style={{
              position: "sticky",
              top: isMobile ? 56 : 64,
              zIndex: 9,
              padding: isMobile ? "8px 12px" : "10px 20px",
              background: token.colorBgContainer,
              borderBottom: `1px solid ${token.colorSplit}`,
              display: "flex",
              justifyContent: "center"
            }}
          >
            <div style={{ width: "100%", maxWidth: 720 }}>
              <GlobalSearch block />
            </div>
          </div>
          {children}
        </Content>
        {isPhone ? <MobileBottomNav unreadMessages={unread} roleCode={user.roleCode} permissions={user.permissions} /> : null}
      </Layout>

      <NotificationDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} />

      {/* 登录后弹窗:展示未读 AppRelease */}
      <ReleasePopup
        release={pendingRelease}
        open={releasePopupOpen && !!pendingRelease && !annualPromptOpen && !isAnnualReviewRoute}
        onClose={async () => {
          // 关闭语义:打 /read 接口 + 清本地状态,避免下次刷新还弹同一条
          if (pendingRelease) {
            try {
              await fetch(`/api/app-releases/${pendingRelease.id}/read`, {
                method: "POST",
                credentials: "include"
              });
            } catch {
              /* 标记失败不影响关闭体验:用户已表达"已读"意图 */
            }
          }
          setReleasePopupOpen(false);
          setPendingRelease(null);
        }}
      />

      <AnnualReviewPrompt
        open={annualPromptOpen && !!annualPrompt}
        year={annualReviewMenuYear}
        userName={user.name || user.employeeNo}
        onLater={() => setAnnualPromptDismissed(true)}
        onWatch={() => {
          navigatingToReviewRef.current = true;
          setAnnualPromptDismissed(true);
          void postAnnualReviewState(annualReviewMenuYear, "start").catch(() => {});
          router.push(`/annual-review/${annualReviewMenuYear}`);
        }}
        onOptOut={async () => {
          await postAnnualReviewState(annualReviewMenuYear, "optOut");
          await mutateAnnualPrompt();
        }}
      />

    </Layout>
  );
}

// URL 与菜单层级不一致的路由 — 按菜单结构定义面包屑,绕开按路径段拆分
const BREADCRUMB_OVERRIDE: Record<string, string[]> = {
  // 历史路由或菜单名与路径段不一致的路由, 统一覆盖为所属新菜单层级
  "/admin/messages": ["系统", "回收与归档"],
  "/admin/system": ["系统", "系统概览"],
  "/admin/dictionaries": ["系统", "字典与参数"],
  "/admin/operation-logs": ["系统", "审计日志"],
  "/admin/trash": ["系统", "回收与归档"],
  "/admin/ai-usage": ["系统", "AI 用量与任务"]
};

const CRUMB_LABEL: Record<string, string> = {
  dashboard: "工作台",
  customers: "客户管理",
  contracts: "合同管理",
  "admin/trash": "回收站",
  invoices: "开票管理",
  payments: "回款管理",
  reconciliation: "对账中心",
  FINANCIAL: "财务经营",
  BUSINESS: "业务经营",
  CUSTOM: "自定义报表",
  statistics: "统计分析",
  overview: "总览",
  "annual-summary": "年度总结",
  aging: "账龄分析",
  performance: "业绩排行",
  "data-quality": "异常数据",
  messages: "通知中心",
  announcements: "公告",
  releases: "更新日志",
  admin: "系统管理",
  users: "员工管理",
  roles: "角色权限",
  departments: "部门管理",
  dictionaries: "数据字典",
  "operation-logs": "操作日志",
  "ai-usage": "AI 用量",
  // 合同工作台 (业务分组子项, 无独立段名映射时会显示英文 workbench)
  workbench: "合同工作台",
  // 员工档案自助编辑 (admin/users/[id]/edit-profile)
  "edit-profile": "编辑档案",
  // 证书到期预警 (员工列表页进入, 无菜单入口)
  certificates: "证书管理",
  expiring: "到期预警",
  new: "新建",
  edit: "编辑"
};

function Crumbs({ pathname, compact }: { pathname: string; compact?: boolean }) {
  const override = pathname.startsWith("/annual-review/")
    ? ["统计分析", "年度回顾"]
    : pathname.startsWith("/announcements/")
      ? ["通知中心", "公告详情"]
      : BREADCRUMB_OVERRIDE[pathname];
  const parts = override ?? pathname.split("/").filter(Boolean);
  if (parts.length === 0) {
    return <Text type="secondary">工作台</Text>;
  }
  // 极窄屏(<576)只显示最后一段,避免"工作台 / 客户管理 / 张三"挤爆 header
  if (compact) {
    const last = parts[parts.length - 1]!;
    return <Text>{CRUMB_LABEL[last] ?? last}</Text>;
  }
  return (
    <span>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? (
            <Text type="secondary" style={{ margin: "0 6px" }}>
              /
            </Text>
          ) : null}
          <Text type={i === parts.length - 1 ? undefined : "secondary"}>
            {CRUMB_LABEL[p] ?? p}
          </Text>
        </span>
      ))}
    </span>
  );
}

