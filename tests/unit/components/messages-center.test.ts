import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Alert, Button, Pagination, Tabs } from "antd";
import { MessagesCenter } from "@/app/(app)/messages/_components/messages-center";
import { AnnouncementTab } from "@/app/(app)/messages/_components/announcement-tab";
import { MessageItem } from "@/components/message/message-item";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { HookHarness, findByType } from "@/tests/helpers/hook-harness";
import type { MessageRowPayload } from "@/lib/message/types";

const nav = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  pathname: "/messages",
  push: vi.fn()
}));

const listMock = vi.hoisted(() => vi.fn());
const actionsMock = vi.hoisted(() => ({
  markRead: vi.fn(async () => true),
  markAll: vi.fn(async () => true),
  isMarking: vi.fn(() => false),
  markingAll: false
}));
const unreadHolder = vi.hoisted(() => ({ count: 5 }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.searchParams,
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push })
}));
vi.mock("@/lib/client/use-breakpoint", () => ({
  useResponsive: () => ({ isMobile: false, isPhone: false, md: true })
}));
vi.mock("@/lib/client/use-message-list", () => ({
  useMessagePage: (params: unknown) => listMock(params)
}));
vi.mock("@/lib/client/use-message-actions", () => ({
  useMessageActions: () => actionsMock
}));
vi.mock("@/lib/message/unread", () => ({
  useUnreadCount: () => unreadHolder.count
}));
vi.mock("@/app/(app)/messages/_components/announcement-tab", () => ({
  AnnouncementTab: () => null
}));
vi.mock("@/components/message/message-item", () => ({
  MessageItem: () => null
}));

const row = (id: string, readAt: string | null = null): MessageRowPayload => ({
  id,
  type: "PAYMENT_RECEIVED",
  title: `消息 ${id}`,
  content: "内容",
  link: { kind: "invoice", id: `inv-${id}` },
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt,
  receiverUserId: "u1"
});

function setupList(overrides: Record<string, unknown> = {}) {
  listMock.mockReturnValue({
    items: [row("m1"), row("m2", "2026-12-31T03:00:00Z")],
    total: 25,
    loading: false,
    refreshing: false,
    error: null,
    refresh: vi.fn(),
    ...overrides
  });
}

async function mountCenter(search = "") {
  nav.searchParams = new URLSearchParams(search);
  const harness = new HookHarness(MessagesCenter, {});
  await harness.flush();
  return harness;
}

beforeEach(() => {
  vi.clearAllMocks();
  unreadHolder.count = 5;
  actionsMock.markingAll = false;
  setupList();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MessagesCenter", () => {
  it("保留四个页签与产品契约边界,旧 archive/recycle 参数回退「全部」", async () => {
    const h = await mountCenter("?tab=archive");
    const tabs = findByType(h.tree, Tabs)[0]!;
    expect(tabs.props.activeKey).toBe("all");
    const items = tabs.props.items as Array<{ key: string }>;
    expect(items.map((i) => i.key)).toEqual(["all", "unread", "read", "announcements"]);
    expect(findByType(h.tree, MessageItem)).toHaveLength(2);
    h.unmount();

    const h2 = await mountCenter("?tab=recycle");
    expect(findByType(h2.tree, Tabs)[0]!.props.activeKey).toBe("all");
    h2.unmount();
  });

  it("URL 页签深链与切换:unread/read 直达,公告不请求消息列表,全部保持 /messages", async () => {
    const h = await mountCenter("?tab=unread");
    expect(findByType(h.tree, Tabs)[0]!.props.activeKey).toBe("unread");
    expect(listMock).toHaveBeenLastCalledWith(expect.objectContaining({ tab: "unread", enabled: true }));

    const tabsProps = findByType(h.tree, Tabs)[0]!.props as { onChange: (k: string) => void };
    tabsProps.onChange("read");
    expect(nav.push).toHaveBeenCalledWith("/messages?tab=read");
    tabsProps.onChange("all");
    expect(nav.push).toHaveBeenCalledWith("/messages");
    tabsProps.onChange("announcements");
    expect(nav.push).toHaveBeenCalledWith("/messages?tab=announcements");
    h.unmount();

    nav.searchParams = new URLSearchParams("tab=announcements");
    const ha = new HookHarness(MessagesCenter, {});
    await ha.flush();
    expect(findByType(ha.tree, Tabs)[0]!.props.activeKey).toBe("announcements");
    expect(findByType(ha.tree, AnnouncementTab)).toHaveLength(1);
    expect(listMock).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    expect(findByType(ha.tree, Pagination)).toHaveLength(0);
    ha.unmount();
  });

  it("页头标记全部已读按未读数禁用,点击调用共享 action", async () => {
    unreadHolder.count = 0;
    const h0 = await mountCenter();
    const headerActions0 = findByType(h0.tree, PageHeader)[0]!.props.actions;
    const markAll0 = findByType(headerActions0, Button).find((b) => b.props.children === "全部标记已读");
    expect(markAll0?.props.disabled).toBe(true);
    h0.unmount();

    unreadHolder.count = 3;
    const h = await mountCenter();
    const headerActions = findByType(h.tree, PageHeader)[0]!.props.actions;
    const markAll = findByType(headerActions, Button).find((b) => b.props.children === "全部标记已读")!;
    expect(markAll.props.disabled).toBe(false);
    (markAll.props.onClick as () => void)();
    expect(actionsMock.markAll).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it("刷新失败但有旧数据时保留旧列表并提示;首次失败展示可重试错误态", async () => {
    setupList({ error: new Error("网络波动") });
    const h = await mountCenter();
    expect(findByType(h.tree, Alert)).toHaveLength(1);
    expect(findByType(h.tree, MessageItem)).toHaveLength(2);
    h.unmount();

    const retry = vi.fn();
    setupList({ items: [], total: 0, error: new Error("服务不可用"), refresh: retry });
    const h2 = await mountCenter();
    expect(findByType(h2.tree, MessageItem)).toHaveLength(0);
    const empty = findByType(h2.tree, EmptyState)[0]!;
    const errProp = empty.props.error as { message: string; onRetry: () => void };
    expect(errProp.message).toBe("服务不可用");
    errProp.onRetry();
    expect(retry).toHaveBeenCalledTimes(1);
    h2.unmount();
  });

  it("打开业务链接走静默乐观标已读,显式按钮走带反馈标已读", async () => {
    const h = await mountCenter();
    const items = findByType(h.tree, MessageItem);
    const r = items[0]!.props.message as MessageRowPayload;
    (items[0]!.props.onLinkClick as (row: MessageRowPayload) => void)(r);
    expect(actionsMock.markRead).toHaveBeenCalledWith(r, { silent: true });
    (items[0]!.props.onMarkRead as (row: MessageRowPayload) => void)(r);
    expect(actionsMock.markRead).toHaveBeenCalledWith(r);
    h.unmount();
  });

  it("原生 popstate 时即使 router searchParams 尚未更新也按地址栏页签对齐", async () => {
    nav.searchParams = new URLSearchParams("tab=unread");
    const listeners = new Map<string, () => void>();
    const fakeWindow = {
      location: { search: "?tab=unread" },
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type)
    };
    vi.stubGlobal("window", fakeWindow);
    const h = new HookHarness(MessagesCenter, {});
    await h.flush();
    expect(findByType(h.tree, Tabs)[0]!.props.activeKey).toBe("unread");

    fakeWindow.location.search = "";
    listeners.get("popstate")?.();
    await h.flush();
    expect(findByType(h.tree, Tabs)[0]!.props.activeKey).toBe("all");
    h.unmount();
    vi.unstubAllGlobals();
  });
});
