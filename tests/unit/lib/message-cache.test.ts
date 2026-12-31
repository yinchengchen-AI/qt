import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyMessageReadToPage,
  applyReadAllToPage,
  emitMessageCache,
  subscribeMessageCache,
  updateMessagePages,
  _resetMessageCacheForTests
} from "@/lib/message/cache";
import type { ListMessagesResponse, MessageRowPayload } from "@/lib/message/types";

const item = (id: string, readAt: string | null = null): MessageRowPayload => ({
  id,
  type: "PAYMENT_RECEIVED",
  title: id,
  content: "",
  link: null,
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt,
  receiverUserId: "u-1"
});

const page = (list: MessageRowPayload[], total = list.length, unreadCount = 1): ListMessagesResponse => ({
  list,
  total,
  page: 1,
  pageSize: 20,
  nextCursor: null,
  unreadCount
});

beforeEach(() => {
  _resetMessageCacheForTests();
});

describe("消息缓存已读归并", () => {
  it("全部视图原地更新 readAt,未读视图移除该行并扣减 total", () => {
    const base = page([item("m1"), item("m2")], 5, 2);
    const updatedAll = applyMessageReadToPage(base, "m1", "2026-12-31T03:00:00.000Z", false);
    expect(updatedAll?.list.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(updatedAll?.list[0]?.readAt).toBe("2026-12-31T03:00:00.000Z");
    expect(updatedAll?.total).toBe(5);

    const updatedUnread = applyMessageReadToPage(base, "m1", "2026-12-31T03:00:00.000Z", true);
    expect(updatedUnread?.list.map((m) => m.id)).toEqual(["m2"]);
    expect(updatedUnread?.total).toBe(4);
    // 原对象不被就地修改
    expect(base.list[0]?.readAt).toBeNull();
    expect(base.total).toBe(5);
  });

  it("目标不在当前页时返回原引用以避免无意义重渲染", () => {
    const base = page([item("m1")], 10, 3);
    expect(applyMessageReadToPage(base, "other", "2026-12-31T03:00:00.000Z")).toBe(base);
    expect(applyMessageReadToPage(undefined, "m1", "2026-12-31T03:00:00.000Z")).toBeUndefined();
  });

  it("全部已读保留既有 readAt,未读视图清空列表", () => {
    const existingReadAt = "2026-12-30T01:00:00.000Z";
    const base = page([item("m1"), item("m2", existingReadAt)], 8, 1);
    const allResult = applyReadAllToPage(base, "2026-12-31T03:00:00.000Z", false);
    expect(allResult?.list.map((m) => m.readAt)).toEqual([
      "2026-12-31T03:00:00.000Z",
      existingReadAt
    ]);
    expect(allResult?.unreadCount).toBe(0);
    expect(allResult?.total).toBe(8);

    const unreadResult = applyReadAllToPage(base, "2026-12-31T03:00:00.000Z", true);
    expect(unreadResult?.list).toEqual([]);
    expect(unreadResult?.total).toBe(0);
  });

  it("infinite 多页更新在所有页都未变化时复用原数组", () => {
    const pages = [page([item("m1")]), page([item("m2")])];
    expect(updateMessagePages(pages, (p) => applyMessageReadToPage(p, "missing", "x"))).toBe(pages);
    const next = updateMessagePages(pages, (p) => applyMessageReadToPage(p, "m2", "2026-12-31T03:00:00.000Z"));
    expect(next).not.toBe(pages);
    expect(next?.[0]).toBe(pages[0]);
    expect(next?.[1]?.list[0]?.readAt).toBe("2026-12-31T03:00:00.000Z");
  });
});

describe("消息缓存事件总线", () => {
  it("订阅/退订生效,单个 listener 抛错不影响其他订阅者", () => {
    const a = vi.fn(() => {
      throw new Error("boom");
    });
    const b = vi.fn();
    const offA = subscribeMessageCache(a);
    subscribeMessageCache(b);
    emitMessageCache({ type: "revalidate" });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    offA();
    emitMessageCache({ type: "revalidate" });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });
});
