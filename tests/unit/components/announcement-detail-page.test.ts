import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import AnnouncementDetailPage from "@/app/(app)/announcements/[id]/page";
import { AnnouncementReadReporter } from "@/app/(app)/announcements/[id]/_components/announcement-read-reporter";
import { findByType } from "@/tests/helpers/hook-harness";

vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => ({ id: "u1", roleCode: "OPS" }))
}));
vi.mock("@/server/services/message/announcement", () => ({
  getAnnouncement: vi.fn(async () => ({
    id: "a-1",
    title: "元旦值班公告",
    content: "第一段\n第二段",
    pinned: true,
    targetRoles: [],
    publishUserId: "ops-1",
    publishAt: new Date("2026-12-31T02:00:00.000Z"),
    effectiveFrom: null,
    effectiveTo: null,
    deletedAt: null
  }))
}));

function collectElements(node: unknown, out: Array<{ type: unknown; props: Record<string, unknown> }> = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, out);
    return out;
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    const el = node as { type: unknown; props: Record<string, unknown> };
    out.push(el);
    for (const value of Object.values(el.props)) collectElements(value, out);
  }
  return out;
}

describe("AnnouncementDetailPage (RSC)", () => {
  it("渲染树没有解构 Typography 产生的 undefined 元素,标题直达且挂载已读上报", async () => {
    const tree = await AnnouncementDetailPage({ params: Promise.resolve({ id: "a-1" }) });
    const all = collectElements(tree);
    expect(all.every((el) => el.type !== undefined && el.type !== null)).toBe(true);
    expect(findByType(tree, AnnouncementReadReporter)).toHaveLength(1);
    expect(findByType(tree, PageHeader)[0]!.props.title).toBe("元旦值班公告");
    const backLink = all.find(
      (el) => el.type === Link && el.props.href === "/messages?tab=announcements"
    );
    expect(backLink).toBeTruthy();
  });
});
