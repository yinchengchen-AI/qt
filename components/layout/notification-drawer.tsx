"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Alert, Badge, Button, Drawer, Skeleton, Space, Tooltip } from "antd";
import { CheckOutlined, ReloadOutlined } from "@ant-design/icons";
import { MessageItem } from "@/components/message/message-item";
import { EmptyState } from "@/components/ui/empty-state";
import { useDrawerMessages } from "@/lib/client/use-message-list";
import { useMessageActions } from "@/lib/client/use-message-actions";
import { useUnreadCount } from "@/lib/message/unread";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useT } from "@/lib/shared/i18n";
import type { MessageRowPayload } from "@/lib/message/types";
import styles from "./notification-drawer.module.css";

export type NotificationDrawerProps = {
  open: boolean;
  onClose: () => void;
};

export function NotificationDrawer({ open, onClose }: NotificationDrawerProps) {
  const t = useT();
  const pathname = usePathname();
  const { isMobile, isPhone } = useResponsive();
  const unreadCount = useUnreadCount();
  const list = useDrawerMessages(open);
  const actions = useMessageActions();
  const prevPathRef = useRef(pathname);

  useEffect(() => {
    if (prevPathRef.current !== pathname) {
      prevPathRef.current = pathname;
      onClose();
    }
  }, [pathname, onClose]);

  const handleLinkClick = (
    row: MessageRowPayload,
    _href: string,
    event: React.MouseEvent<HTMLAnchorElement>
  ) => {
    void actions.markRead(row, { silent: true });
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      onClose();
    }
  };

  return (
    <Drawer
      title={
        <span className={styles.title}>
          <span>{t("messages.title")}</span>
          {unreadCount > 0 ? <Badge count={unreadCount} overflowCount={99} size="small" /> : null}
        </span>
      }
      open={open}
      onClose={onClose}
      placement={isMobile ? "bottom" : "right"}
      size={isMobile ? "85vh" : 440}
      styles={{
        body: { padding: isMobile ? "4px 12px 12px" : "4px 16px 16px" },
        footer: { padding: "12px 16px" }
      }}
      extra={
        <Space size={4}>
          <Tooltip title={t("messages.action.refresh")}>
            <Button
              type="text"
              size="small"
              icon={<ReloadOutlined spin={list.refreshing && !list.loadingMore} />}
              aria-label={t("messages.action.refresh")}
              onClick={() => void list.refresh()}
            />
          </Tooltip>
          <Tooltip title={t("messages.markAllRead")}>
            <Button
              type="text"
              size="small"
              icon={<CheckOutlined />}
              aria-label={t("messages.markAllRead")}
              disabled={unreadCount === 0}
              loading={actions.markingAll}
              onClick={() => void actions.markAll()}
            >
              {isPhone ? null : t("messages.markAllRead")}
            </Button>
          </Tooltip>
        </Space>
      }
      footer={
        <div className={styles.footer}>
          <span className={styles.footerSummary}>
            {t("messages.summary.unread", { n: unreadCount })}
          </span>
          <Link href="/messages" className={styles.footerLink} onClick={() => onClose()}>
            {t("messages.drawer.viewAll")}
          </Link>
        </div>
      }
    >
      {list.loading && list.items.length === 0 ? (
        <div aria-busy="true" aria-label={t("messages.drawer.loading")}>
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className={styles.skeletonItem}>
              <Skeleton active title={{ width: "45%" }} paragraph={{ rows: 2 }} />
            </div>
          ))}
        </div>
      ) : null}

      {list.error && list.items.length === 0 && !list.loading ? (
        <EmptyState
          error={{
            message: list.error.message,
            onRetry: () => void list.refresh()
          }}
          title={t("messages.error.load")}
          height={220}
        />
      ) : null}

      {list.error && list.items.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          title={t("messages.error.refresh")}
          description={list.error.message}
          className={styles.alert}
          action={
            <Button size="small" onClick={() => void list.refresh()}>
              {t("messages.action.retry")}
            </Button>
          }
        />
      ) : null}

      {!list.loading && !list.error && list.items.length === 0 ? (
        <EmptyState
          empty
          title={t("messages.empty")}
          description={t("messages.drawer.hint")}
          height={220}
        />
      ) : null}

      {list.items.length > 0 ? (
        <div data-testid="notification-drawer-list">
          {list.items.map((row) => (
            <MessageItem
              key={row.id}
              message={row}
              variant="compact"
              marking={actions.isMarking(row.id)}
              onMarkRead={(r) => void actions.markRead(r)}
              onLinkClick={handleLinkClick}
            />
          ))}
        </div>
      ) : null}

      {list.hasMore ? (
        <div className={styles.loadMore}>
          <Button type="link" size="small" loading={list.loadingMore} onClick={list.loadMore}>
            {t("messages.drawer.loadMore")}
          </Button>
        </div>
      ) : null}
    </Drawer>
  );
}
