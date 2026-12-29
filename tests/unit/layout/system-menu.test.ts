import { describe, expect, it } from "vitest";
import { MENU, filterMenu, findSelectedKey } from "@/components/layout/menu-config";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";

describe("【系统】菜单新结构", () => {
  it("系统分组 path 为 /admin，仅含固定顺序的 5 个新子菜单且无消息归档/更新日志", () => {
    const sys = MENU.find((m) => m.name === "系统");
    expect(sys).toBeDefined();
    expect(sys?.path).toBe("/admin");
    expect(sys?.permission).toBeUndefined();

    const children = sys?.children ?? [];
    expect(children.map((c) => c.path)).toEqual([
      "/admin/system",
      "/admin/dictionaries",
      "/admin/operation-logs",
      "/admin/trash",
      "/admin/ai-usage"
    ]);
    expect(children.map((c) => c.name)).toEqual([
      "系统概览",
      "字典与参数",
      "审计日志",
      "回收与归档",
      "AI 用量与任务"
    ]);
    expect(children.map((c) => c.name)).not.toContain("消息归档");
    expect(children.map((c) => c.name)).not.toContain("更新日志");
    expect(children.map((c) => c.permission)).toEqual([
      { resource: RESOURCE.SYSTEM_OPS, action: ACTION.READ },
      { resource: RESOURCE.SYSTEM_CONFIG, action: ACTION.READ },
      { resource: RESOURCE.OPERATION_LOG, action: ACTION.READ },
      { resource: RESOURCE.SYSTEM_DATA, action: ACTION.READ },
      { resource: RESOURCE.AI_USAGE, action: ACTION.READ }
    ]);

    const employee = MENU.find((m) => m.name === "员工管理");
    expect(employee?.children?.map((c) => c.path)).toContain("/admin/users");
  });

  it("findSelectedKey 返回带 __group 的受控展开键，且员工管理与顶层叶子行为正确", () => {
    expect(findSelectedKey("/admin/system")).toEqual({
      key: "/admin/system",
      open: ["/admin__group"]
    });
    expect(findSelectedKey("/admin/ai-usage")).toEqual({
      key: "/admin/ai-usage",
      open: ["/admin__group"]
    });
    expect(findSelectedKey("/admin/users")).toEqual({
      key: "/admin/users",
      open: ["/admin/users__group"]
    });
    expect(findSelectedKey("/dashboard")).toEqual({
      key: "/dashboard",
      open: []
    });
    expect(findSelectedKey("/releases")).toEqual({
      key: "/releases",
      open: []
    });
  });

  it("普通员工仅有 DICTIONARY.READ / APP_RELEASE.READ 时系统菜单完全隐藏", () => {
    const visible = filterMenu(MENU, [
      { resource: RESOURCE.DICTIONARY, actions: [ACTION.READ] },
      { resource: RESOURCE.APP_RELEASE, actions: [ACTION.READ] }
    ]);
    expect(visible.find((m) => m.name === "系统")).toBeUndefined();
  });

  it("仅授予 AI_USAGE.READ 的非管理员只见 AI 用量与任务一个子项", () => {
    const visible = filterMenu(MENU, [
      { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }
    ]);
    const sys = visible.find((m) => m.name === "系统");
    expect(sys).toBeDefined();
    expect(sys?.children?.map((c) => c.path)).toEqual(["/admin/ai-usage"]);
  });
});
