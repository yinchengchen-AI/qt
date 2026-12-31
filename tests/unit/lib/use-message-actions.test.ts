import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMessageActions } from "@/lib/client/use-message-actions";
import { HookHarness } from "@/tests/helpers/hook-harness";
import { subscribeMessageCache } from "@/lib/message/cache";
import type { MessageRowPayload } from "@/lib/message/types";

const apiMocks = vi.hoisted(() => ({
  markMessageReadApi: vi.fn(),
  markAllMessagesReadApi: vi.fn()
}));
const unreadMocks = vi.hoisted(() => ({
  adjustUnreadCount: vi.fn(),
  setUnreadCount: vi.fn(),
  refreshUnread: vi.fn(async () => ({ unreadCount: 0 }))
}));
const msgMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/lib/client/message-api", () => apiMocks);
vi.mock("@/lib/message/unread", () => unreadMocks);

const row = (id: string, readAt: string | null = null): MessageRowPayload => ({
  id,
  type: "PAYMENT_RECEIVED",
  title: id,
  content: "",
  link: null,
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt,
  receiverUserId: "u1"
});

function makeHarness() {
  return new HookHarness(useMessageActions, {}, {
    contexts: new Map<unknown, unknown>([
      ["app-context", { message: msgMock, modal: {}, notification: {} }]
    ])
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useMessageActions", () => {
  it("跨组件并发标同一条消息已读只发一次请求、只乐观扣一次未读,乐观状态立即生效", async () => {
    const pending = deferred<{ readAt: string }>();
    apiMocks.markMessageReadApi.mockReturnValueOnce(pending.promise);
    const events: string[] = [];
    const off = subscribeMessageCache((e) => {
      events.push(e.type === "read" ? `read:${e.id}` : e.type);
    });

    const h1 = makeHarness();
    const h2 = makeHarness();
    await h1.flush();
    await h2.flush();

    const p1 = (h1.tree as ReturnType<typeof useMessageActions>).markRead(row("m1"));
    const p2 = (h2.tree as ReturnType<typeof useMessageActions>).markRead(row("m1"));
    expect(apiMocks.markMessageReadApi).toHaveBeenCalledTimes(1);
    expect(unreadMocks.adjustUnreadCount).toHaveBeenCalledTimes(1);
    expect(unreadMocks.adjustUnreadCount).toHaveBeenCalledWith(-1);
    expect(events).toContain("read:m1");
    await h1.flush();
    expect((h1.tree as ReturnType<typeof useMessageActions>).isMarking("m1")).toBe(true);

    pending.resolve({ readAt: "2026-12-31T03:00:00.000Z" });
    await expect(Promise.all([p1, p2])).resolves.toEqual([true, true]);
    await h1.flush();
    expect((h1.tree as ReturnType<typeof useMessageActions>).isMarking("m1")).toBe(false);
    off();
    h1.unmount();
    h2.unmount();
  });

  it("已读消息不再发请求;接口失败返回 false 并提示且触发缓存对账", async () => {
    const events: string[] = [];
    const off = subscribeMessageCache((e) => {
      events.push(e.type);
    });
    const h = makeHarness();
    await h.flush();
    const actions = h.tree as ReturnType<typeof useMessageActions>;
    await expect(actions.markRead(row("m-read", "2026-12-31T01:00:00Z"))).resolves.toBe(true);
    expect(apiMocks.markMessageReadApi).not.toHaveBeenCalled();

    apiMocks.markMessageReadApi.mockRejectedValueOnce(new Error("网络异常"));
    await expect(actions.markRead(row("m2"))).resolves.toBe(false);
    expect(msgMock.error).toHaveBeenCalledWith("网络异常");
    apiMocks.markMessageReadApi.mockRejectedValueOnce(new Error("后台标读失败"));
    await expect(actions.markRead(row("m3"), { silent: true })).resolves.toBe(false);
    expect(msgMock.error).toHaveBeenCalledWith("后台标读失败");
    expect(events).toContain("revalidate");
    expect(unreadMocks.refreshUnread).toHaveBeenCalled();
    off();
    h.unmount();
  });

  it("全部已读立即清零红点并广播缓存更新,成功后给出条数提示", async () => {
    apiMocks.markAllMessagesReadApi.mockResolvedValueOnce({ updated: 3 });
    const events: string[] = [];
    const off = subscribeMessageCache((e) => {
      events.push(e.type);
    });
    const h = makeHarness();
    await h.flush();
    await expect((h.tree as ReturnType<typeof useMessageActions>).markAll()).resolves.toBe(true);
    expect(unreadMocks.setUnreadCount).toHaveBeenCalledWith(0);
    expect(events[0]).toBe("readAll");
    expect(events).toContain("revalidate");
    expect(msgMock.success).toHaveBeenCalledWith("已标记 3 条消息为已读");
    off();
    h.unmount();
  });
});
