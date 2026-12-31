import { describe, expect, it, vi } from "vitest";
import Link from "next/link";
import { Button } from "antd";
import { MessageItem, type MessageItemProps } from "@/components/message/message-item";
import { HookHarness, findByType } from "@/tests/helpers/hook-harness";
import type { MessageRowPayload } from "@/lib/message/types";

const baseRow: MessageRowPayload = {
  id: "m1",
  type: "CONTRACT_EXPIRING",
  title: "合同即将到期",
  content: "合同将在 7 天后到期，请及时跟进续签事宜。",
  link: { kind: "contract", id: "c-1" },
  createdAt: "2026-12-31T02:00:00.000Z",
  readAt: null,
  receiverUserId: "u1"
};

async function renderItem(props: Partial<MessageItemProps> = {}) {
  const full: MessageItemProps = {
    message: baseRow,
    onMarkRead: vi.fn(),
    onLinkClick: vi.fn(),
    ...props
  };
  const harness = new HookHarness(MessageItem, full);
  await harness.flush();
  return { harness, full };
}

describe("MessageItem", () => {
  it("未读且有链接: 显示标记已读图标按钮与真实 Link,点击链接走 onLinkClick", async () => {
    const { harness, full } = await renderItem();
    const tree = harness.tree;
    const buttons = findByType(tree, Button);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.props["aria-label"]).toBe("标记已读");
    (buttons[0]!.props.onClick as () => void)();
    expect(full.onMarkRead).toHaveBeenCalledWith(baseRow);

    const links = findByType(tree, Link);
    expect(links.length).toBe(2);
    for (const link of links) expect(link.props.href).toBe("/contracts/c-1");
    const event = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    (links[1]!.props.onClick as (e: unknown) => void)(event);
    expect(full.onLinkClick).toHaveBeenCalledWith(baseRow, "/contracts/c-1", event);
    expect(full.onMarkRead).toHaveBeenCalledTimes(1);
  });

  it("已读消息不再露出标记已读按钮但保留业务跳转", async () => {
    const { harness } = await renderItem({ message: { ...baseRow, readAt: "2026-12-31T03:00:00.000Z" } });
    expect(findByType(harness.tree, Button)).toHaveLength(0);
    expect(findByType(harness.tree, Link).length).toBe(2);
    expect((harness.tree as { props: { "data-unread": string } }).props["data-unread"]).toBe("false");
  });

  it("无业务链接的未读消息依然可以通过按钮标已读,不渲染坏链接", async () => {
    const { harness, full } = await renderItem({ message: { ...baseRow, link: null } });
    expect(findByType(harness.tree, Link)).toHaveLength(0);
    const buttons = findByType(harness.tree, Button);
    expect(buttons).toHaveLength(1);
    (buttons[0]!.props.onClick as () => void)();
    expect(full.onMarkRead).toHaveBeenCalledWith(expect.objectContaining({ id: "m1" }));
  });
});
