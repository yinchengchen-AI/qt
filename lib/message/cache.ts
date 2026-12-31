import type { ListMessagesResponse } from "@/lib/message/types";

export function applyMessageReadToPage(
  page: ListMessagesResponse | undefined,
  id: string,
  readAt: string,
  unread?: boolean
): ListMessagesResponse | undefined {
  if (!page) return page;
  if (!page.list.some((m) => m.id === id)) return page;
  const list =
    unread === true
      ? page.list.filter((m) => m.id !== id)
      : page.list.map((m) => (m.id === id ? { ...m, readAt } : m));
  return {
    ...page,
    list,
    total: unread === true && typeof page.total === "number" ? Math.max(0, page.total - 1) : page.total,
    unreadCount: Math.max(0, page.unreadCount - 1)
  };
}

export function applyReadAllToPage(
  page: ListMessagesResponse | undefined,
  readAt: string,
  unread?: boolean
): ListMessagesResponse | undefined {
  if (!page) return page;
  if (unread === true) {
    return { ...page, list: [], total: 0, unreadCount: 0 };
  }
  return {
    ...page,
    list: page.list.map((m) => (m.readAt ? m : { ...m, readAt })),
    unreadCount: 0
  };
}

/** 批量更新 SWRInfinite 的页数组, 没有任何一页变化时复用原数组引用。 */
export function updateMessagePages(
  pages: ListMessagesResponse[] | undefined,
  update: (page: ListMessagesResponse | undefined) => ListMessagesResponse | undefined
): ListMessagesResponse[] | undefined {
  if (!pages) return pages;
  let changed = false;
  const next = pages.map((page) => {
    const updated = update(page) ?? page;
    if (updated !== page) changed = true;
    return updated;
  });
  return changed ? next : pages;
}

export type MessageCacheEvent =
  | { type: "read"; id: string; readAt: string }
  | { type: "readAll"; readAt: string }
  | { type: "revalidate" };

type MessageCacheListener = (event: MessageCacheEvent) => void;
const listeners = new Set<MessageCacheListener>();

export function subscribeMessageCache(listener: MessageCacheListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitMessageCache(event: MessageCacheEvent): void {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // 单个订阅者异常不能阻断其他页面/抽屉同步。
    }
  }
}

export function _resetMessageCacheForTests(): void {
  listeners.clear();
}
