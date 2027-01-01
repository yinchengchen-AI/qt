import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Authority } from "@/app/(app)/statistics/aging/_components/authority";

const sessionHolder = vi.hoisted(() => ({ data: null as unknown }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: sessionHolder.data }),
}));

function session(roleCode: string, permissions: unknown) {
  return { user: { id: "u1", roleCode, permissions } };
}

function renderAuthority(data: unknown) {
  sessionHolder.data = data;
  return renderToStaticMarkup(createElement(Authority, {
    code: "INVOICE:CREATE",
    fallback: createElement("span", null, "fallback-denied"),
  } as unknown as ComponentProps<typeof Authority>, createElement("span", null, "allowed-child")));
}

describe("Authority 使用 session.user.permissions 运行时真源", () => {
  it("SALES 会话明确含 INVOICE:CREATE 时渲染 children", () => {
    const html = renderAuthority(session("SALES", [{ resource: "INVOICE", actions: ["CREATE"] }]));
    expect(html).toContain("allowed-child");
    expect(html).not.toContain("fallback-denied");
  });

  it.each(["ADMIN", "FINANCE"])("%s 静态角色即使默认允许，会话缺少权限也渲染 fallback", (roleCode) => {
    const html = renderAuthority(session(roleCode, [{ resource: "INVOICE", actions: ["READ"] }]));
    expect(html).toContain("fallback-denied");
    expect(html).not.toContain("allowed-child");
  });

  it("无 session、非法 code 的既有 fallback/放行行为保持", () => {
    expect(renderAuthority(null)).toContain("fallback-denied");
    sessionHolder.data = session("SALES", []);
    const invalid = renderToStaticMarkup(createElement(Authority, {
      code: "invalid",
      fallback: createElement("span", null, "fallback-denied"),
    } as unknown as ComponentProps<typeof Authority>, createElement("span", null, "allowed-child")));
    expect(invalid).toContain("allowed-child");
  });
});

describe("PermissionGovernanceNotice", () => {
  it("展示两层权限、读开放/写归属与 service 硬门说明，Alert 使用 title 而非 message", async () => {
    const mod = await import("@/app/(app)/admin/roles/_components/permission-governance-notice").catch(() => null);
    expect(mod).not.toBeNull();
    if (!mod) return;
    const element = mod.PermissionGovernanceNotice();
    expect(element.props.title).toBe("角色权限与业务硬门说明");
    expect(element.props.message).toBeUndefined();
    const html = renderToStaticMarkup(element);
    expect(html).toContain("Role.permissions");
    expect(html).toContain("FINANCE/ADMIN");
    expect(html).toContain("读开放");
    expect(html).toContain("归属");
    expect(html).toContain("不能绕过");
    expect(html).toContain("具体以后端 service 校验为准");
  });
});
