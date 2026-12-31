import { describe, expect, it } from "vitest";
import {
  mergeMessagePages,
  messageCenterHref,
  normalizeMessageRow,
  parseMessageCenterTab,
  relativeMessageTime,
  unreadParamForTab
} from "@/lib/message/center";
import { formatDate } from "@/lib/shared/format";
import type { MessageRowPayload } from "@/lib/message/types";

const row = (id: string, overrides: Partial<MessageRowPayload> = {}): MessageRowPayload => ({
  id,
  type: "PAYMENT_RECEIVED",
  title: `消息 ${id}`,
  content: "内容",
  link: null,
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt: null,
  receiverUserId: "u-1",
  ...overrides
});

describe("通知中心页签与 URL", () => {
  it("解析四个合法页签,未知或已下线页签回退到全部", () => {
    expect(parseMessageCenterTab("all")).toBe("all");
    expect(parseMessageCenterTab("unread")).toBe("unread");
    expect(parseMessageCenterTab("read")).toBe("read");
    expect(parseMessageCenterTab("announcements")).toBe("announcements");
    expect(parseMessageCenterTab("archive")).toBe("all");
    expect(parseMessageCenterTab("recycle")).toBe("all");
    expect(parseMessageCenterTab("unknown")).toBe("all");
    expect(parseMessageCenterTab(null)).toBe("all");
  });

  it("默认「全部」保持干净的 /messages,其余页签可深链", () => {
    expect(messageCenterHref("all")).toBe("/messages");
    expect(messageCenterHref("unread")).toBe("/messages?tab=unread");
    expect(messageCenterHref("read")).toBe("/messages?tab=read");
    expect(messageCenterHref("announcements")).toBe("/messages?tab=announcements");
  });

  it("unread 查询参数保留三态语义", () => {
    expect(unreadParamForTab("all")).toBeUndefined();
    expect(unreadParamForTab("unread")).toBe(true);
    expect(unreadParamForTab("read")).toBe(false);
  });
});

describe("消息展示与流负载归一化", () => {
  it("相对时间覆盖刚刚/分钟/小时/天及一周以上日期", () => {
    const now = new Date("2026-12-31T12:00:00.000Z").getTime();
    expect(relativeMessageTime(new Date(now - 10_000).toISOString(), now)).toBe("刚刚");
    expect(relativeMessageTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe("5 分钟前");
    expect(relativeMessageTime(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe("3 小时前");
    expect(relativeMessageTime(new Date(now - 2 * 86_400_000).toISOString(), now)).toBe("2 天前");
    const oldIso = new Date(now - 9 * 86_400_000).toISOString();
    expect(relativeMessageTime(oldIso, now)).toBe(formatDate(oldIso));
    expect(relativeMessageTime("not-a-date", now)).toBe("-");
    // 未来时间(时钟偏差)不倒退成负数
    expect(relativeMessageTime(new Date(now + 60_000).toISOString(), now)).toBe("刚刚");
  });

  it("SSE 行归一化 readAt/content/link,并拒绝缺关键字段的对象", () => {
    const normalized = normalizeMessageRow({
      id: "m-1",
      type: "PAYMENT_RECEIVED",
      title: "回款到账",
      createdAt: new Date("2026-12-31T02:00:00.000Z").toISOString(),
      receiverUserId: "u-1",
      link: { kind: "payment", id: "p-1" }
    });
    expect(normalized).toEqual({
      id: "m-1",
      type: "PAYMENT_RECEIVED",
      title: "回款到账",
      content: "",
      link: { kind: "payment", id: "p-1" },
      createdAt: "2026-12-31T02:00:00.000Z",
      readAt: null,
      receiverUserId: "u-1"
    });
    expect(normalizeMessageRow(null)).toBeNull();
    expect(normalizeMessageRow("x")).toBeNull();
    expect(normalizeMessageRow({ type: "T", title: "t", createdAt: "2026-12-31T02:00:00Z" })).toBeNull();
    expect(normalizeMessageRow({ id: "m", type: "T", title: "t", createdAt: "bad" })).toBeNull();
  });
});

describe("分页合并与 SSE 去重", () => {
  it("cursor 多页合并按 id 去重并保持首次出现顺序", () => {
    expect(mergeMessagePages(undefined)).toEqual([]);
    expect(
      mergeMessagePages([
        { list: [row("m1"), row("m2")], nextCursor: "c1", unreadCount: 2 },
        undefined,
        { list: [row("m2"), row("m3")], nextCursor: null, unreadCount: 2 }
      ]).map((m) => m.id)
    ).toEqual(["m1", "m2", "m3"]);
  });
});
