import { beforeEach, describe, expect, it, vi } from "vitest";
import Link from "next/link";
import { Drawer } from "antd";
import { NotificationDrawer } from "@/components/layout/notification-drawer";
import { MessageItem } from "@/components/message/message-item";
import { EmptyState } from "@/components/ui/empty-state";
import { HookHarness, findByType } from "@/tests/helpers/hook-harness";
import type { MessageRowPayload } from "@/lib/message/types";

const drawerListMock = vi.hoisted(() => vi.fn());
const actionsMock = vi.hoisted(() => ({
  markRead: vi.fn(async () => true),
  markAll: vi.fn(async () => true),
  isMarking: vi.fn(() => false),
  markingAll: false
}));
const unreadHolder = vi.hoisted(() => ({ count: 2 }));
const responsiveHolder = vi.hoisted(() => ({ isMobile: false, isPhone: false }));
const pathnameHolder = vi.hoisted(() => ({ value: "/dashboard" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameHolder.value
}));
vi.mock("@/lib/client/use-breakpoint", () => ({
  useResponsive: () => responsiveHolder
}));
vi.mock("@/lib/client/use-message-list", () => ({
  useDrawerMessages: (open: boolean) => drawerListMock(open)
}));
vi.mock("@/lib/client/use-message-actions", () => ({
  useMessageActions: () => actionsMock
}));
vi.mock("@/lib/message/unread", () => ({
  useUnreadCount: () => unreadHolder.count
}));
vi.mock("@/components/message/message-item", () => ({
  MessageItem: () => null
}));

const row = (id: string): MessageRowPayload => ({
  id,
  type: "PAYMENT_RECEIVED",
  title: `回款 ${id}`,
  content: "内容",
  link: { kind: "payment", id: `p-${id}` },
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt: null,
  receiverUserId: "u1"
});

beforeEach(() => {
  vi.clearAllMocks();
  unreadHolder.count = 2;
  responsiveHolder.isMobile = false;
  responsiveHolder.isPhone = false;
  pathnameHolder.value = "/dashboard";
  drawerListMock.mockReturnValue({
    items: [row("1"), row("2")],
    hasMore: true,
    loading: false,
    loadingMore: false,
    refreshing: false,
    error: null,
    loadMore: vi.fn(),
    refresh: vi.fn()
  });
});

describe("NotificationDrawer", () => {
  it("桌面右侧/移动底部弹出,保留加载更多与查看全部", async () => {
    const onClose = vi.fn();
    const h = new HookHarness(NotificationDrawer, { open: true, onClose });
    await h.flush();
    expect(drawerListMock).toHaveBeenLastCalledWith(true);
    const drawer = findByType(h.tree, Drawer)[0]!;
    expect(drawer.props.placement).toBe("right");
    const footerLinks = findByType(drawer.props.footer, Link);
    const viewAll = footerLinks.find((l) => l.props.href === "/messages");
    expect(viewAll).toBeTruthy();
    expect(viewAll!.props.children).toBe("查看全部消息 →");
    h.unmount();

    responsiveHolder.isMobile = true;
    responsiveHolder.isPhone = true;
    const hm = new HookHarness(NotificationDrawer, { open: true, onClose });
    await hm.flush();
    expect(findByType(hm.tree, Drawer)[0]!.props.placement).toBe("bottom");
    hm.unmount();
  });

  it("抽屉内点击链接乐观静默标已读;普通点击关闭抽屉,Cmd/Ctrl 新标签点击不关闭", async () => {
    const onClose = vi.fn();
    const h = new HookHarness(NotificationDrawer, { open: true, onClose });
    await h.flush();
    const items = findByType(h.tree, MessageItem);
    expect(items).toHaveLength(2);
    const r = items[0]!.props.message as MessageRowPayload;

    (items[0]!.props.onLinkClick as (...args: unknown[]) => void)(r, "/payments/p-1", {
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false
    });
    expect(actionsMock.markRead).toHaveBeenCalledWith(r, { silent: true });
    expect(onClose).toHaveBeenCalledTimes(1);

    (items[0]!.props.onLinkClick as (...args: unknown[]) => void)(r, "/payments/p-1", {
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it("路由变化自动关闭抽屉;加载失败展示重试而非伪装空列表", async () => {
    const onClose = vi.fn();
    const h = new HookHarness(NotificationDrawer, { open: true, onClose });
    await h.flush();
    pathnameHolder.value = "/customers";
    await h.updateProps({ open: true, onClose });
    expect(onClose).toHaveBeenCalled();
    h.unmount();

    drawerListMock.mockReturnValue({
      items: [],
      hasMore: false,
      loading: false,
      loadingMore: false,
      refreshing: false,
      error: new Error("加载超时"),
      loadMore: vi.fn(),
      refresh: vi.fn()
    });
    const h2 = new HookHarness(NotificationDrawer, { open: true, onClose });
    await h2.flush();
    expect(findByType(h2.tree, EmptyState)).toHaveLength(1);
    expect(findByType(h2.tree, MessageItem)).toHaveLength(0);
    h2.unmount();
  });
});
