import type { ListMessagesResponse, MessageRowPayload } from "@/lib/message/types";
import { formatDate } from "@/lib/shared/format";

export const MESSAGE_CENTER_TABS = ["all", "unread", "read", "announcements"] as const;
export type MessageCenterTab = (typeof MESSAGE_CENTER_TABS)[number];
export type MessageListTab = Exclude<MessageCenterTab, "announcements">;

export function parseMessageCenterTab(raw: string | null | undefined): MessageCenterTab {
  if (raw === "announcements" || raw === "unread" || raw === "read") return raw;
  return "all";
}

export function messageCenterHref(tab: MessageCenterTab): string {
  return tab === "all" ? "/messages" : `/messages?tab=${tab}`;
}

export function unreadParamForTab(tab: MessageListTab): boolean | undefined {
  if (tab === "unread") return true;
  if (tab === "read") return false;
  return undefined;
}

/** 相对时间: 刚刚 / N 分钟前 / N 小时前 / N 天前 / 超过一周显示绝对日期。 */
export function relativeMessageTime(iso: string, nowMs = Date.now()): string {
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return "-";
  const min = Math.floor(Math.max(0, nowMs - timestamp) / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} 天前`;
  return formatDate(iso);
}

function toIsoString(value: unknown): string | null {
  const d = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/** 归一化 HTTP / SSE 返回的消息行; 缺关键字段或时间非法时返回 null。 */
export function normalizeMessageRow(input: unknown): MessageRowPayload | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const obj = input as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id) return null;
  if (typeof obj.type !== "string" || !obj.type) return null;
  if (typeof obj.title !== "string") return null;
  const createdAt = toIsoString(obj.createdAt);
  if (!createdAt) return null;
  const readAt = obj.readAt == null ? null : toIsoString(obj.readAt);
  const link =
    obj.link && typeof obj.link === "object" && !Array.isArray(obj.link)
      ? (obj.link as Record<string, unknown>)
      : null;
  return {
    id: obj.id,
    type: obj.type,
    title: obj.title,
    content: typeof obj.content === "string" ? obj.content : "",
    link,
    createdAt,
    readAt,
    receiverUserId: typeof obj.receiverUserId === "string" ? obj.receiverUserId : ""
  };
}

/** 合并 cursor 分页结果并按 id 去重, 防止新消息插入导致页边界重叠时出现重复 key。 */
export function mergeMessagePages(pages: ReadonlyArray<ListMessagesResponse | undefined> | undefined): MessageRowPayload[] {
  if (!pages) return [];
  const seen = new Set<string>();
  const out: MessageRowPayload[] = [];
  for (const page of pages) {
    if (!page) continue;
    for (const item of page.list) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}
