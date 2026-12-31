import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiRequestError,
  deleteAnnouncementApi,
  fetchAnnouncementsPage,
  fetchMessagesPage,
  markAllMessagesReadApi,
  markMessageReadApi,
  saveAnnouncementApi
} from "@/lib/client/message-api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("message-api 消息请求", () => {
  it("页码模式保留 unread 三态并规范化返回列表", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        code: 0,
        data: {
          list: [
            {
              id: "m1",
              type: "PAYMENT_RECEIVED",
              title: "t",
              content: "c",
              createdAt: "2026-12-31T02:00:00.000Z",
              readAt: null,
              receiverUserId: "u1",
              link: null
            }
          ],
          total: 3,
          page: 2,
          pageSize: 10,
          nextCursor: null,
          unreadCount: 1
        }
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchMessagesPage({ page: 2, pageSize: 10, unread: false });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url, "http://localhost");
    expect(u.pathname).toBe("/api/messages");
    expect(u.searchParams.get("page")).toBe("2");
    expect(u.searchParams.get("pageSize")).toBe("10");
    expect(u.searchParams.get("unread")).toBe("false");
    expect(u.searchParams.has("cursor")).toBe(false);
    expect(init.credentials).toBe("include");
    expect(res.total).toBe(3);
    expect(res.list).toHaveLength(1);

    await fetchMessagesPage({ page: 1, pageSize: 20 });
    const [allUrl] = fetchMock.mock.calls[1] as unknown as [string];
    expect(new URL(allUrl, "http://localhost").searchParams.has("unread")).toBe(false);
  });

  it("cursor 模式首页显式发送空 cursor 参数", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        code: 0,
        data: { list: [], nextCursor: "next-1", pageSize: 20, unreadCount: 0 }
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await fetchMessagesPage({ cursor: null, pageSize: 20 });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(new URL(url, "http://localhost").searchParams.get("cursor")).toBe("");
    expect(res.nextCursor).toBe("next-1");
  });

  it("HTTP 非 2xx、业务 code!=0 与非 JSON 响应都抛出带详情的 ApiRequestError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse({ code: 400, errorCode: "VALIDATION_FAILED", message: "参数错误", details: [{ path: ["title"], message: "太短" }] }, 400)
    ));
    await expect(fetchMessagesPage({ page: 1 })).rejects.toMatchObject({
      name: "ApiRequestError",
      status: 400,
      message: "参数错误",
      details: [{ path: ["title"], message: "太短" }]
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad Gateway</html>", { status: 502 })));
    const err = await fetchMessagesPage({ page: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).status).toBe(502);
    expect((err as ApiRequestError).message).toContain("502");
  });

  it("单条已读、全部已读接口方法与编码正确", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ code: 0, data: { readAt: "2026-12-31T03:00:00.000Z", updated: 4 } })
    );
    vi.stubGlobal("fetch", fetchMock);
    await markMessageReadApi("m/1");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/messages/m%2F1");
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("PATCH");

    const r = await markAllMessagesReadApi();
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/messages/mark-all-read");
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");
    expect(r.updated).toBe(4);
  });
});

describe("message-api 公告请求", () => {
  it("列表、创建、更新、删除分别使用正确方法、URL 与 JSON body", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ code: 0, data: { list: [], total: 0, id: "a1", ok: true } })
    );
    vi.stubGlobal("fetch", fetchMock);

    await fetchAnnouncementsPage({ page: 2, pageSize: 10, keyword: "春节" });
    const listUrl = new URL(fetchMock.mock.calls[0]![0], "http://localhost");
    expect(listUrl.pathname).toBe("/api/announcements");
    expect(listUrl.searchParams.get("keyword")).toBe("春节");

    const input = {
      title: "春节放假通知",
      content: "正文",
      pinned: false,
      effectiveFrom: null,
      effectiveTo: null,
      targetRoles: []
    };
    await saveAnnouncementApi(input);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/announcements");
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual(input);

    await saveAnnouncementApi(input, "a1");
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/announcements/a1");
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("PATCH");

    await deleteAnnouncementApi("a1");
    expect(fetchMock.mock.calls[3]?.[0]).toBe("/api/announcements/a1");
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe("DELETE");
  });
});
