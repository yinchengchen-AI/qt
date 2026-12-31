import useSWR, { mutate } from "swr";

const UNREAD_KEY = "/api/messages/unread-count";

const fetcher = async (url: string) => {
  const r = await fetch(url, { credentials: "include" });
  const j = await r.json();
  if (!r.ok || j.code !== 0 || !j.data) {
    throw new Error(j.message || `请求失败 (${r.status})`);
  }
  return j.data as { unreadCount: number };
};

export function useUnreadCount() {
  const { data } = useSWR<{ unreadCount: number }>(UNREAD_KEY, fetcher, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
    refreshInterval: 60_000,
  });
  return data?.unreadCount ?? 0;
}

export function refreshUnread() {
  return mutate(UNREAD_KEY);
}

/** 本地乐观同步未读红点, 不发额外请求; 后续 SSE / 轮询会对账精确值。 */
export function setUnreadCount(count: number): void {
  void mutate<{ unreadCount: number }>(
    UNREAD_KEY,
    { unreadCount: Math.max(0, Math.round(count)) },
    { revalidate: false }
  );
}

export function adjustUnreadCount(delta: number): void {
  void mutate<{ unreadCount: number }>(
    UNREAD_KEY,
    (current) => ({ unreadCount: Math.max(0, (current?.unreadCount ?? 0) + delta) }),
    { revalidate: false }
  );
}
