import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMessagePage, useDrawerMessages } from "@/lib/client/use-message-list";
import { useMessageRealtime } from "@/lib/client/use-message-realtime";
import { HookHarness } from "@/tests/helpers/hook-harness";
import { subscribeMessageCache, _resetMessageCacheForTests } from "@/lib/message/cache";
import type { ListMessagesResponse, MessageRowPayload } from "@/lib/message/types";

const apiMock = vi.hoisted(() => ({
  fetchMessagesPage: vi.fn(async () => ({ list: [], nextCursor: null, unreadCount: 0 }))
}));
const swrMock = vi.hoisted(() => vi.fn());
const infiniteMock = vi.hoisted(() => vi.fn());
const streamHolder = vi.hoisted(() => ({
  options: null as { onKick?: () => void; onNewMessage?: (row: MessageRowPayload) => void } | null
}));
const unreadMocks = vi.hoisted(() => ({
  adjustUnreadCount: vi.fn(),
  refreshUnread: vi.fn(async () => ({ unreadCount: 1 }))
}));

vi.mock("@/lib/client/message-api", () => apiMock);
vi.mock("swr", () => ({ default: (...args: unknown[]) => swrMock(...args) }));
vi.mock("swr/infinite", () => ({ default: (...args: unknown[]) => infiniteMock(...args) }));
vi.mock("@/lib/client/use-message-stream", () => ({
  useMessageStream: (options: typeof streamHolder.options) => {
    streamHolder.options = options;
  }
}));
vi.mock("@/lib/message/unread", () => unreadMocks);

const row = (id: string): MessageRowPayload => ({
  id,
  type: "PAYMENT_RECEIVED",
  title: id,
  content: "",
  link: null,
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt: null,
  receiverUserId: "u1"
});

const page = (list: MessageRowPayload[], nextCursor: string | null = null): ListMessagesResponse => ({
  list,
  total: list.length,
  page: 1,
  pageSize: 20,
  nextCursor,
  unreadCount: 1
});

beforeEach(() => {
  vi.clearAllMocks();
  _resetMessageCacheForTests();
  apiMock.fetchMessagesPage.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useMessagePage", () => {
  it("key 表达三态筛选与 enabled 开关,缓存事件驱动本地归并并在卸载后解绑", async () => {
    const localMutate = vi.fn();
    swrMock.mockReturnValue({
      data: page([row("m1"), row("m2")]),
      error: undefined,
      isLoading: false,
      isValidating: false,
      mutate: localMutate
    });
    const h = new HookHarness(useMessagePage, { tab: "unread" as const, page: 2, pageSize: 20 });
    await h.flush();
    const key = swrMock.mock.calls[0]![0] as unknown[];
    expect(key).toEqual(["messages:page", 2, 20, true]);

    const fetcher = swrMock.mock.calls[0]![1] as (k: unknown[]) => Promise<unknown>;
    await fetcher(["messages:page", 2, 20, true]);
    expect(apiMock.fetchMessagesPage).toHaveBeenCalledWith({ page: 2, pageSize: 20, unread: true });

    const { emitMessageCache } = await import("@/lib/message/cache");
    emitMessageCache({ type: "read", id: "m1", readAt: "2026-12-31T03:00:00.000Z" });
    expect(localMutate).toHaveBeenCalledTimes(1);
    const updater = localMutate.mock.calls[0]![0] as (p: ListMessagesResponse) => ListMessagesResponse;
    expect(updater(page([row("m1"), row("m2")], null)).list.map((m) => m.id)).toEqual(["m2"]);

    emitMessageCache({ type: "revalidate" });
    expect(localMutate).toHaveBeenCalledTimes(2);
    h.unmount();
    emitMessageCache({ type: "revalidate" });
    expect(localMutate).toHaveBeenCalledTimes(2);

    const h2 = new HookHarness(useMessagePage, { tab: "all" as const, page: 1, pageSize: 20, enabled: false });
    await h2.flush();
    expect(swrMock.mock.calls.at(-1)![0]).toBeNull();
    h2.unmount();
  });
});

describe("useDrawerMessages", () => {
  it("关闭时 key 为 null;游标逐页推进,loadMore 在加载中防重复点击", async () => {
    const setSize = vi.fn();
    const localMutate = vi.fn();
    infiniteMock.mockReturnValue({
      data: [page([row("m1")], "cur-1"), page([row("m2")], null)],
      error: undefined,
      isLoading: false,
      isValidating: false,
      size: 2,
      setSize,
      mutate: localMutate
    });
    const h = new HookHarness(useDrawerMessages, false);
    await h.flush();
    const closedGetKey = infiniteMock.mock.calls[0]![0] as (i: number, prev: unknown) => unknown;
    expect(closedGetKey(0, null)).toBeNull();
    h.unmount();

    const hOpen = new HookHarness(useDrawerMessages, true);
    await hOpen.flush();
    const getKey = infiniteMock.mock.calls.at(-1)![0] as (i: number, prev: ListMessagesResponse | null) => unknown;
    expect(getKey(0, null)).toEqual(["messages:drawer-cursor", "", 20]);
    expect(getKey(1, page([row("m1")], "cur-1"))).toEqual(["messages:drawer-cursor", "cur-1", 20]);
    expect(getKey(1, page([row("m1")], null))).toBeNull();

    const result = hOpen.tree as ReturnType<typeof useDrawerMessages>;
    expect(result.items.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(result.hasMore).toBe(false);
    result.loadMore();
    expect(setSize).not.toHaveBeenCalled();
    hOpen.unmount();

    infiniteMock.mockReturnValue({
      data: [page([row("m1")], "cur-1")],
      error: undefined,
      isLoading: false,
      isValidating: false,
      size: 1,
      setSize,
      mutate: localMutate
    });
    const hMore = new HookHarness(useDrawerMessages, true);
    await hMore.flush();
    (hMore.tree as ReturnType<typeof useDrawerMessages>).loadMore();
    expect(setSize).toHaveBeenCalledTimes(1);
    const sizeUpdater = setSize.mock.calls[0]![0] as (n: number) => number;
    expect(sizeUpdater(1)).toBe(2);
    hMore.unmount();
  });
});

describe("useMessageRealtime", () => {
  it("连续 message:new 乐观 +1 并合并成一次尾部对账,kick 在页面隐藏时不重拉列表", async () => {
    await Promise.resolve();
    const h = new HookHarness(useMessageRealtime, {});
    await h.flush();
    const events: string[] = [];
    const off = subscribeMessageCache((e) => events.push(e.type));

    vi.useFakeTimers();
    streamHolder.options?.onNewMessage?.(row("n1"));
    streamHolder.options?.onNewMessage?.({ ...row("n2"), readAt: "2026-12-31T03:00:00Z" });
    streamHolder.options?.onNewMessage?.(row("n3"));
    expect(unreadMocks.adjustUnreadCount).toHaveBeenCalledTimes(2);
    expect(unreadMocks.adjustUnreadCount).toHaveBeenNthCalledWith(1, 1);
    expect(unreadMocks.adjustUnreadCount).toHaveBeenNthCalledWith(2, 1);
    expect(unreadMocks.refreshUnread).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(unreadMocks.refreshUnread).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(unreadMocks.refreshUnread).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["revalidate"]);

    vi.useRealTimers();
    vi.stubGlobal("document", { visibilityState: "hidden" });
    streamHolder.options?.onKick?.();
    expect(unreadMocks.refreshUnread).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["revalidate"]);
    vi.stubGlobal("document", { visibilityState: "visible" });
    streamHolder.options?.onKick?.();
    expect(events).toEqual(["revalidate", "revalidate"]);

    off();
    h.unmount();
  });
});
