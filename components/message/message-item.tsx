"use client";

import Link from "next/link";
import { Button, Tooltip } from "antd";
import { ArrowRightOutlined, CheckOutlined } from "@ant-design/icons";
import { StatusTag } from "@/components/ui/status-tag";
import { buildMessageLinkHref } from "@/lib/message/link";
import { relativeMessageTime } from "@/lib/message/center";
import { formatDateTime } from "@/lib/shared/format";
import { useT } from "@/lib/shared/i18n";
import type { MessageRowPayload } from "@/lib/message/types";
import styles from "./message-item.module.css";

export type MessageItemProps = {
  message: MessageRowPayload;
  variant?: "page" | "compact";
  marking?: boolean;
  onMarkRead: (row: MessageRowPayload) => void;
  onLinkClick?: (
    row: MessageRowPayload,
    href: string,
    event: React.MouseEvent<HTMLAnchorElement>
  ) => void;
};

export function MessageItem({
  message,
  variant = "page",
  marking = false,
  onMarkRead,
  onLinkClick
}: MessageItemProps) {
  const t = useT();
  const unread = !message.readAt;
  const href = buildMessageLinkHref(message.link);

  const handleLinkClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (href) onLinkClick?.(message, href, event);
  };

  return (
    <article
      className={`${styles.item} ${variant === "compact" ? styles.compact : ""}`}
      data-unread={unread ? "true" : "false"}
      data-message-id={message.id}
      aria-label={message.title}
    >
      <span className={styles.dotSlot}>
        {unread ? (
          <span
            className={styles.unreadDot}
            role="img"
            aria-label={t("messages.tag.unread")}
            title={t("messages.tag.unread")}
          />
        ) : null}
      </span>

      <div className={styles.body}>
        <div className={styles.metaRow}>
          <StatusTag status={message.type} domain="message" />
          <time dateTime={message.createdAt} title={formatDateTime(message.createdAt)} className={styles.time}>
            {relativeMessageTime(message.createdAt)}
          </time>
        </div>
        <div className={`${styles.title} ${unread ? styles.titleUnread : ""}`}>
          {href ? (
            <Link href={href} className={styles.titleLink} onClick={handleLinkClick}>
              {message.title}
            </Link>
          ) : (
            message.title
          )}
        </div>
        {message.content ? <p className={styles.preview}>{message.content}</p> : null}
      </div>

      <div className={styles.actions}>
        {unread ? (
          <Tooltip title={t("messages.action.markRead")}>
            <Button
              type="text"
              size="small"
              icon={<CheckOutlined />}
              aria-label={t("messages.action.markRead")}
              loading={marking}
              onClick={() => onMarkRead(message)}
            />
          </Tooltip>
        ) : null}
        {href ? (
          <Tooltip title={t("messages.action.view")}>
            <Link
              href={href}
              className={styles.iconLink}
              aria-label={t("messages.action.view")}
              onClick={handleLinkClick}
            >
              <ArrowRightOutlined />
            </Link>
          </Tooltip>
        ) : null}
      </div>
    </article>
  );
}
