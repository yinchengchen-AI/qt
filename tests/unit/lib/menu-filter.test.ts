// 侧边栏菜单按权限过滤回归测试
// 锁住 #2 修复:
//   旧实现: 全部用户看到同一份完整菜单, 内部管理类入口(员工管理/角色权限/操作日志等)
//     对非 ADMIN 用户可见, 点击会被后端 403, UX 差且暴露内部结构。
//   新实现: filterMenu 根据 user.permissions 过滤, 父组仅在有可见子项时保留。
//
// 不渲染 React 组件, 直接验证 menu-config 导出的真实 MENU 与 filterMenu 在角色矩阵下的行为。
import { describe, it, expect } from "vitest";
import { MENU, filterMenu } from "@/components/layout/menu-config";
import { ROLE_PERMISSIONS } from "@/lib/shared/permissions";

// 有子项的分组其 path 只是容器路径(如员工管理父组 path 与员工列表同为 /admin/users),不计入叶子入口。
function leafPaths(items: ReturnType<typeof filterMenu>): string[] {
  return items.flatMap((m) =>
    m.children?.length ? m.children.map((c) => c.path) : [m.path]
  );
}

describe("filterMenu 行为契约", () => {
  it("ADMIN 看到所有菜单项", () => {
    const r = filterMenu(MENU, ROLE_PERMISSIONS.ADMIN);
    const allPaths = leafPaths(r);
    expect(allPaths).toContain("/dashboard");
    expect(allPaths).toContain("/admin/users");
    expect(allPaths).toContain("/admin/roles");
    expect(allPaths).toContain("/admin/departments");
    expect(allPaths).toContain("/admin/operation-logs");
    expect(allPaths).toContain("/admin/ai-usage");
    expect(allPaths).toContain("/admin/trash");
    expect(allPaths).toContain("/admin/system");
    expect(allPaths).toContain("/admin/dictionaries");
    expect(allPaths).not.toContain("/admin/messages");
    expect(allPaths).not.toContain("/releases");
  });

  it("SALES 保留工作台(员工管理与【系统】入口均被过滤)", () => {
    const r = filterMenu(MENU, ROLE_PERMISSIONS.SALES);
    const allPaths = leafPaths(r);
    expect(allPaths).toContain("/dashboard");
    expect(allPaths).not.toContain("/admin/users");
    expect(allPaths).not.toContain("/admin/roles");
    expect(allPaths).not.toContain("/admin/departments");
    expect(allPaths).not.toContain("/admin/operation-logs");
    expect(allPaths).not.toContain("/admin/ai-usage");
    expect(allPaths).not.toContain("/admin/trash");
    expect(allPaths).not.toContain("/admin/system");
    expect(allPaths).not.toContain("/admin/dictionaries");
    expect(allPaths).not.toContain("/releases");
    expect(r.find((m) => m.name === "系统")).toBeUndefined();
  });

  it("OPS 看到部门管理(DEPARTMENT.CREATE), 但看不到用户/角色与新【系统】入口", () => {
    const r = filterMenu(MENU, ROLE_PERMISSIONS.OPS);
    const allPaths = leafPaths(r);
    expect(allPaths).toContain("/admin/departments");
    expect(r.find((m) => m.name === "员工管理")?.children?.map((c) => c.path)).toEqual([
      "/admin/departments"
    ]);
    expect(allPaths).not.toContain("/admin/users");
    expect(allPaths).not.toContain("/admin/roles");
    expect(allPaths).not.toContain("/admin/operation-logs");
    expect(allPaths).not.toContain("/admin/ai-usage");
    expect(allPaths).not.toContain("/admin/trash");
    expect(allPaths).not.toContain("/admin/system");
    expect(allPaths).not.toContain("/admin/dictionaries");
    expect(allPaths).not.toContain("/releases");
    expect(r.find((m) => m.name === "系统")).toBeUndefined();
  });

  it("无 permission 字段的菜单项(无脑全可见)始终保留", () => {
    const r = filterMenu(MENU, ROLE_PERMISSIONS.FINANCE);
    const dashItem = r.find((m) => m.path === "/dashboard");
    expect(dashItem).toBeDefined();
  });

  it("父组在所有子项都被过滤时整体隐藏", () => {
    const r = filterMenu(MENU, ROLE_PERMISSIONS.SALES);
    const systemGroup = r.find((m) => m.name === "系统");
    expect(systemGroup).toBeUndefined();
    expect(r.find((m) => m.path === "/admin")).toBeUndefined();
  });
});
