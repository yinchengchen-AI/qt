"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Alert, Badge, Button, Pagination, Skeleton, Space, Tabs, Tooltip } from "antd";
import { CheckOutlined, ReloadOutlined } from "@ant-design/icons";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { MessageItem } from "@/components/message/message-item";
import { AnnouncementTab } from "@/app/(app)/messages/_components/announcement-tab";
import { useMessagePage } from "@/lib/client/use-message-list";
import { useMessageActions } from "@/lib/client/use-message-actions";
import { useUnreadCount } from "@/lib/message/unread";
import {
  messageCenterHref,
  parseMessageCenterTab,
  type MessageCenterTab,
  type MessageListTab
} from "@/lib/message/center";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useT } from "@/lib/shared/i18n";
import styles from "./messages-center.module.css";

export function MessagesCenter() {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isMobile, isPhone } = useResponsive();
  const [tab, setTab] = useState<MessageCenterTab>(() =>
    parseMessageCenterTab(searchParams.get("tab"))
  );
  const isAnnouncementTab = tab === "announcements";
  const messageTab: MessageListTab = tab === "announcements" ? "all" : tab;
  const unreadCount = useUnreadCount();
  const actions = useMessageActions();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  useEffect(() => {
    setTab(parseMessageCenterTab(searchParams.get("tab")));
  }, [searchParams]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      // WebKit 偶发在 goBack + reload 后未同步 router 的 searchParams, 直接读地址栏兜底。
      setTab(parseMessageCenterTab(new URLSearchParams(window.location.search).get("tab")));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    setPage(1);
  }, [tab]);

  const list = useMessagePage({
    tab: messageTab,
    page,
    pageSize,
    enabled: !isAnnouncementTab
  });

  useEffect(() => {
    if (isAnnouncementTab || list.loading || list.error) return;
    if (list.total > 0 && (page - 1) * pageSize >= list.total) {
      setPage(Math.max(1, Math.ceil(list.total / pageSize)));
    }
  }, [isAnnouncementTab, list.loading, list.error, list.total, page, pageSize]);

  const handleTabChange = useCallback(
    (key: string) => {
      const nextTab: MessageCenterTab = parseMessageCenterTab(key);
      setTab(nextTab);
      const target = messageCenterHref(nextTab);
      const currentSearch = searchParams.toString();
      const current = currentSearch ? `${pathname}?${currentSearch}` : pathname;
      if (target !== current) router.push(target);
    },
    [pathname, router, searchParams]
  );

  const tabs = useMemo(
    () => [
      { key: "all", label: t("messages.tab.all") },
      {
        key: "unread",
        label: (
          <Space size={6}>
            <span>{t("messages.tab.unread")}</span>
            {unreadCount > 0 ? <Badge count={unreadCount} overflowCount={99} size="small" /> : null}
          </Space>
        )
      },
      { key: "read", label: t("messages.tab.read") },
      { key: "announcements", label: t("messages.tab.announcements") }
    ],
    [t, unreadCount]
  );

  const emptyTitle =
    tab === "unread"
      ? t("messages.empty.unread")
      : tab === "read"
        ? t("messages.empty.read")
        : t("messages.empty");

  return (
    <Page>
      <PageHeader
        title={t("messages.title")}
        subtitle={t("messages.subtitle")}
        actions={
          !isAnnouncementTab ? (
            <Space wrap>
              <Tooltip title={t("messages.action.refresh")}>
                <Button
                  icon={<ReloadOutlined spin={list.refreshing && !list.loading} />}
                  aria-label={t("messages.action.refresh")}
                  onClick={() => void list.refresh()}
                />
              </Tooltip>
              <Button
                icon={<CheckOutlined />}
                aria-label={t("messages.markAllRead")}
                disabled={unreadCount === 0}
                loading={actions.markingAll}
                onClick={() => void actions.markAll()}
              >
                {t("messages.markAllRead")}
              </Button>
            </Space>
          ) : undefined
        }
      />

      <div className={styles.tabsBar}>
        <Tabs
          activeKey={tab}
          onChange={handleTabChange}
          items={tabs}
          size={isMobile ? "small" : "middle"}
          tabBarStyle={{ marginBottom: 0 }}
        />
      </div>

      {isAnnouncementTab ? (
        <AnnouncementTab />
      ) : (
        <div data-testid="message-list">
          <section className={styles.messagePanel} aria-label={t("messages.title")}>
            {list.loading && list.items.length === 0 ? (
              <div aria-busy="true" aria-label={t("messages.drawer.loading")}>
                {Array.from({ length: 5 }, (_, i) => (
                  <div key={i} className={styles.skeletonRow}>
                    <Skeleton active title={{ width: "38%" }} paragraph={{ rows: 2 }} />
                  </div>
                ))}
              </div>
            ) : null}

            {list.error && list.items.length === 0 && !list.loading ? (
              <EmptyState
                error={{ message: list.error.message, onRetry: () => void list.refresh() }}
                title={t("messages.error.load")}
                height={260}
              />
            ) : null}

            {list.error && list.items.length > 0 ? (
              <div className={styles.alertWrap}>
                <Alert
                  type="warning"
                  showIcon
                  title={t("messages.error.refresh")}
                  description={list.error.message}
                  action={
                    <Button size="small" onClick={() => void list.refresh()}>
                      {t("messages.action.retry")}
                    </Button>
                  }
                />
              </div>
            ) : null}

            {!list.loading && !list.error && list.items.length === 0 ? (
              <EmptyState
                empty
                title={emptyTitle}
                height={240}
                action={
                  tab === "unread" ? (
                    <Button onClick={() => handleTabChange("all")}>
                      {t("messages.empty.viewAll")}
                    </Button>
                  ) : undefined
                }
              />
            ) : null}

            {list.items.length > 0 ? (
              <div aria-busy={list.refreshing || undefined}>
                {list.items.map((row) => (
                  <MessageItem
                    key={row.id}
                    message={row}
                    marking={actions.isMarking(row.id)}
                    onMarkRead={(r) => void actions.markRead(r)}
                    onLinkClick={(r) => {
                      // 乐观标已读同步完成, 真实 PATCH 在后台进行, 不阻塞 Link 跳转。
                      void actions.markRead(r, { silent: true });
                    }}
                  />
                ))}
              </div>
            ) : null}

            {list.total > 0 ? (
              <div className={styles.paginationBar}>
                <Pagination
                  current={page}
                  pageSize={pageSize}
                  total={list.total}
                  size={isMobile ? "small" : "middle"}
                  simple={isPhone}
                  showSizeChanger={!isMobile}
                  pageSizeOptions={[10, 20, 50]}
                  showTotal={isMobile ? undefined : (n) => t("messages.total", { n })}
                  onChange={(nextPage, nextPageSize) => {
                    if (nextPageSize !== pageSize) {
                      setPageSize(nextPageSize);
                      setPage(1);
                    } else {
                      setPage(nextPage);
                    }
                  }}
                />
              </div>
            ) : null}
          </section>
        </div>
      )}
    </Page>
  );
}
