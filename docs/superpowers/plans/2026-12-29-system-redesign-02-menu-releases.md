# 系统菜单重构 Batch 2（菜单骨架与更新日志迁移） Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将【系统】侧栏改为 5 个权限子菜单，把更新日志入口迁移到右上角头像下拉（带未读角标），修复更新日志"未读数永不减少"问题并增加只读阅读统计；完成 `/admin` 智能跳转和 `/admin/system` 权限壳页。

**Architecture:** 菜单与权限通过 `hasMenuPermission(user.permissions, ...)` 过滤（`filterMenu` 已内置"子项全不可见则隐藏父组"）。更新日志未读计数用 SWR key `"/api/app-releases/latest"` 在头像下拉与 `/releases` 页之间共享缓存；阅读统计走独立只读 API，不破坏全自动发布架构。

**Tech Stack:** Next.js 16 App Router、React 19、TypeScript、Ant Design 6、SWR、Vitest、Playwright。

**Spec:** `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md`

**前置条件:** Batch 1（`2026-12-29-system-redesign-01-foundation.md`）已执行完成（`RESOURCE.SYSTEM_*` 与 `RESOURCE.AI_USAGE` 已可用）。

## Global Constraints

- TypeScript；2 空格缩进、单引号；`noUncheckedIndexedAccess`（索引访问兜底）；开启 `strict`。
- 权限真源是 DB `Role.permissions`；前端按钮/菜单按 `user.permissions` 显隐，API 与 service 必须用 `requirePermission` 兜底。
- 更新日志全自动发布（`publish.ts` 唯一写入路径），不恢复手工新建/编辑/删除版本接口；阅读统计保持只读。
- `/admin/messages` 页面文件在本批次**暂不改动**（保留源码供 Batch 4 迁移其消息归档 UI），本批次只从侧栏移除它的入口；它的 `redirect` 放在 Batch 4 执行。`/admin/trash` 页面也在 Batch 4 重做，本批次侧栏 `/admin/trash` 菜单指向现有页面即可正常打开。
- 密钥类配置不进入前端；所有页面在移动端/iPad 适配（`useResponsive()`，按钮文字不溢出）。
- 每个 Task 独立 commit（Conventional Commits 中文描述），不 bump 版本、不部署；本计划收束跑 `npm run typecheck` + `npm run lint` + `npm test`。

---

### Task 1: 侧栏 5 个子菜单与头像下拉更新日志入口

**Files:**
- Modify: `components/layout/dashboard-shell.tsx`（`MENU` 约 141-162 行、`userMenu` 约 328-348 行、`Dropdown` 约 599 行、面包屑映射约 860-900 行）
- Test: `tests/unit/layout/system-menu.test.ts`

**Interfaces:**
- Consumes: Batch 1 的 `RESOURCE.SYSTEM_OPS / SYSTEM_CONFIG / SYSTEM_DATA / AI_USAGE`；现有 `filterMenu(items, permissions)`（子项过滤且空子项隐藏父组）、接口 `GET /api/app-releases/latest`（返回 `{ code: 0, data: { totalPublished, totalRead, release } }`）。
- Produces:
  - 从 `dashboard-shell.tsx` 导出 `MENU` 与 `filterMenu`（加 `export` 关键字供单测 import）。
  - 头像下拉新增 `key: "releases"` 菜单项（带未读角标），侧栏【系统】仅含 5 个新子菜单。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/layout/system-menu.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import React from "react";
import { MENU, filterMenu } from "@/components/layout/dashboard-shell";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";

describe("【系统】菜单新结构", () => {
  it("系统分组包含且仅包含 5 个新子菜单，顺序固定且无消息归档/更新日志", () => {
    const sys = MENU.find((m) => m.name === "系统");
    expect(sys).toBeDefined();
    expect(sys!.path).toBe("/admin");
    expect(sys!.children?.map((c) => c.path)).toEqual([
      "/admin/system",
      "/admin/dictionaries",
      "/admin/operation-logs",
      "/admin/trash",
      "/admin/ai-usage",
    ]);
    expect(sys!.children?.map((c) => c.name)).toEqual([
      "系统概览", "字典与参数", "审计日志", "回收与归档", "AI 用量与任务",
    ]);
  });

  it("普通员工仅有 DICTIONARY.READ / APP_RELEASE.READ 时系统菜单完全隐藏", () => {
    const perms = [
      { resource: RESOURCE.DICTIONARY, actions: [ACTION.READ] },
      { resource: RESOURCE.APP_RELEASE, actions: [ACTION.READ] },
    ];
    const visible = filterMenu(MENU, perms);
    expect(visible.find((m) => m.name === "系统")).toBeUndefined();
  });

  it("仅授予 AI_USAGE.READ 的非管理员只见 AI 用量与任务一个子项", () => {
    const visible = filterMenu(MENU, [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    const sys = visible.find((m) => m.name === "系统");
    expect(sys?.children?.map((c) => c.path)).toEqual(["/admin/ai-usage"]);
  });
});
```

注：若单测直接 import 带 JSX/CSS 或浏览器依赖的 `dashboard-shell.tsx` 报错（如 antd pro 组件依赖 `window`），把 `MENU`、`MenuItem` 类型、`hasMenuPermission`、`filterMenu` 抽到纯模块 `components/layout/menu-config.ts` 并从 `dashboard-shell.tsx` import 与 re-export（测试改从 `@/components/layout/menu-config` 导入更稳——**默认采用此抽取方案**：创建 `components/layout/menu-config.ts` 放纯配置与过滤函数，`dashboard-shell.tsx` 保留 `import { MENU, filterMenu } from "./menu-config"`，测试从 `menu-config` 导入，避免在 Node 环境加载整套页面布局副作用）。用 `tsx`/vitest node 环境跑纯 TS 无 JSX 文件最干净。

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/layout/system-menu.test.ts`
Expected: FAIL（找不到新菜单配置或导出）。

- [ ] **Step 3: 实现菜单配置抽取与头像下拉入口**

1. 新建 `components/layout/menu-config.ts`（无 JSX 图标文件/组件引用问题：icon 是 JSX 元素，如果放 `.ts` 文件 JSX 会编译报错——**因此 `menu-config.ts` 里的 `MenuItem.icon` 改为存图标组件类型或直接让 `menu-config` 不包含 icon**：最简洁做法是 `menu-config.ts` 只导出 `MENU_ITEMS` 配置（`icon?: never` 不在其中），由 `dashboard-shell.tsx` 给它套上 icons 或用 `.tsx` 后缀命名 `components/layout/menu-config.tsx`。采用 `components/layout/menu-config.tsx` 后缀最省事，原样迁移 `MenuItem` 类型、`hasMenuPermission`、`filterMenu`、`MENU` 代码，仅修改系统分组：

```tsx
  {
    path: "/admin",
    name: "系统",
    icon: <SettingOutlined />,
    children: [
      { path: "/admin/system", name: "系统概览", permission: { resource: RESOURCE.SYSTEM_OPS, action: ACTION.READ } },
      { path: "/admin/dictionaries", name: "字典与参数", permission: { resource: RESOURCE.SYSTEM_CONFIG, action: ACTION.READ } },
      { path: "/admin/operation-logs", name: "审计日志", permission: { resource: RESOURCE.OPERATION_LOG, action: ACTION.READ } },
      { path: "/admin/trash", name: "回收与归档", permission: { resource: RESOURCE.SYSTEM_DATA, action: ACTION.READ } },
      { path: "/admin/ai-usage", name: "AI 用量与任务", permission: { resource: RESOURCE.AI_USAGE, action: ACTION.READ } }
    ]
  }
```

并在 `menu-config.tsx` 中 `export` `MenuItem` 类型、`filterMenu`、`MENU`；`dashboard-shell.tsx` 删除原重复定义改为 `import { MENU, filterMenu, type MenuItem } from "./menu-config";`。

2. 更新面包屑映射（`dashboard-shell.tsx` 中硬编码 label 映射表，约 860-895 行）：将 `"/admin/messages": ["系统管理", "消息归档"]` 改为 `"/admin/messages": ["系统", "回收与归档"]`；补充 `"/admin/system": ["系统", "系统概览"]`、`"/admin/dictionaries": ["系统", "字典与参数"]`、`"/admin/operation-logs": ["系统", "审计日志"]`、`"/admin/trash": ["系统", "回收与归档"]`、`"/admin/ai-usage": ["系统", "AI 用量与任务"]`；把 `"/releases"`（若映射表里写成系统管理前缀）的面包屑改为 `["更新日志"]`（先读该区域实际数据结构再对齐键值格式）。

3. 头像下拉未读角标：在 `dashboard-shell.tsx` 顶部加 `import useSWR from "swr";` 和 `FileTextOutlined` 图标导入（若 `@ant-design/icons` 导入行已有其它图标，追加 `FileTextOutlined`）。在 `userMenu` 定义上方加：

```tsx
  const { data: releaseLatest, mutate: mutateReleaseLatest } = useSWR<{
    code: number;
    data?: { totalPublished?: number; totalRead?: number };
  }>(
    user.permissions.some((p) => p.resource === RESOURCE.APP_RELEASE && p.actions.includes(ACTION.READ))
      ? "/api/app-releases/latest"
      : null,
    async (url: string) => {
      const r = await fetch(url, { credentials: "include" });
      return r.json();
    }
  );
  const releaseUnread =
    releaseLatest?.code === 0 && releaseLatest.data
      ? Math.max(0, (releaseLatest.data.totalPublished ?? 0) - (releaseLatest.data.totalRead ?? 0))
      : 0;
```

把 `userMenu` 中 `{ type: "divider" }` 与 `logout` 之间插入更新日志项（`const userMenu: MenuProps["items"] = [...]` 中间插入）：

```tsx
    {
      key: "releases",
      icon: <FileTextOutlined />,
      label: (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 120, justifyContent: "space-between" }}>
          <span>更新日志</span>
          {releaseUnread > 0 ? <Badge count={releaseUnread} size="small" /> : null}
        </span>
      ),
      onClick: () => {
        void mutateReleaseLatest();
        router.push("/releases");
      }
    },
```

检查 `Badge` 是否已在 `dashboard-shell.tsx` 的 antd 导入列表中（第 599 行上方用了 `<Badge>`，说明已导入，直接复用）。

- [ ] **Step 4: 运行测试与类型检查**

Run: `npx vitest run tests/unit/layout/system-menu.test.ts && npx tsc --noEmit`
Expected: 测试 PASS，`tsc` 无新增类型错误。

- [ ] **Step 5: Commit**

```bash
git add components/layout/menu-config.tsx components/layout/dashboard-shell.tsx tests/unit/layout/system-menu.test.ts
git commit -m "feat(layout): 重组系统菜单为 5 个子项并将更新日志移入头像下拉"
```

---

### Task 2: `/admin` 智能重定向与 `/admin/system` 权限壳页

**Files:**
- Create: `lib/shared/admin-nav.ts`
- Modify: `app/(app)/admin/page.tsx`
- Create: `app/(app)/admin/system/page.tsx`
- Test: `tests/unit/layout/admin-nav.test.ts`

**Interfaces:**
- Consumes: `getSessionUser()`（`@/server/auth/session`）返回的 `SessionUser.permissions`；`ErrorBox` 组件（先执行 `rg "export.*ErrorBox" components` 获取真实 import 路径）。
- Produces: 纯函数 `resolveAdminLanding(permissions: { resource: Resource; actions: Action[] }[]): string`（按序返回第一个有 READ 权限的子菜单路径，均无则返回 `"/dashboard"`）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/layout/admin-nav.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { resolveAdminLanding } from "@/lib/shared/admin-nav";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";

describe("resolveAdminLanding", () => {
  it("按权限优先级返回落点", () => {
    expect(resolveAdminLanding([{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }])).toBe("/admin/system");
    expect(resolveAdminLanding([{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }])).toBe("/admin/dictionaries");
    expect(resolveAdminLanding([{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }])).toBe("/admin/operation-logs");
    expect(resolveAdminLanding([{ resource: RESOURCE.CUSTOMER, actions: [ACTION.READ] }])).toBe("/dashboard");
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/layout/admin-nav.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现纯函数、重定向页与系统概览壳页**

1. 创建 `lib/shared/admin-nav.ts`：

```ts
import { ACTION, RESOURCE, type Action, type Resource } from "./permissions";

const ORDER: Array<{ path: string; resource: Resource }> = [
  { path: "/admin/system", resource: RESOURCE.SYSTEM_OPS },
  { path: "/admin/dictionaries", resource: RESOURCE.SYSTEM_CONFIG },
  { path: "/admin/operation-logs", resource: RESOURCE.OPERATION_LOG },
  { path: "/admin/trash", resource: RESOURCE.SYSTEM_DATA },
  { path: "/admin/ai-usage", resource: RESOURCE.AI_USAGE },
];

export function resolveAdminLanding(permissions: { resource: Resource; actions: Action[] }[]): string {
  for (const item of ORDER) {
    if (permissions.some((p) => p.resource === item.resource && p.actions.includes(ACTION.READ))) {
      return item.path;
    }
  }
  return "/dashboard";
}
```

2. 重写 `app/(app)/admin/page.tsx`：

```tsx
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth/session";
import { resolveAdminLanding } from "@/lib/shared/admin-nav";

export default async function AdminIndex() {
  const user = await getSessionUser();
  redirect(user ? resolveAdminLanding(user.permissions) : "/dashboard");
}
```

3. 创建 `app/(app)/admin/system/page.tsx`（Batch 6 会替换占位注释为完整看板；`ErrorBox` import 按 `rg` 结果调整）：

```tsx
import { getSessionUser } from "@/server/auth/session";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { ErrorBox } from "@/components/ui/error-box";

export default async function SystemOverviewPage() {
  const user = await getSessionUser();
  const canRead = user?.permissions.some(
    (p) => p.resource === RESOURCE.SYSTEM_OPS && p.actions.includes(ACTION.READ)
  );
  if (!canRead) {
    return (
      <Page>
        <ErrorBox title="无权限">当前账号没有查看系统概览的权限，请联系管理员授权</ErrorBox>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title="系统概览" subtitle="应用健康、备份状态与定时任务运行情况" />
      {/* SYSTEM_OVERVIEW_PLACEHOLDER: Batch 6 Task 7 替换为完整客户端看板组件 */}
    </Page>
  );
}
```

- [ ] **Step 4: 运行测试与类型检查**

Run: `npx vitest run tests/unit/layout/admin-nav.test.ts tests/unit/layout/system-menu.test.ts && npx tsc --noEmit`
Expected: PASS，`tsc` 无错误。

- [ ] **Step 5: Commit**

```bash
git add lib/shared/admin-nav.ts "app/(app)/admin/page.tsx" "app/(app)/admin/system/page.tsx" tests/unit/layout/admin-nav.test.ts
git commit -m "feat(admin): 实现 /admin 按权限跳转与系统概览权限壳页"
```

---

### Task 3: 更新日志后端——全部已读、`importantOnly` 筛选与只读阅读统计

**Files:**
- Modify: `server/services/app-release/index.ts`
- Modify: `app/api/app-releases/route.ts`（zod 加 `importantOnly`）
- Create: `app/api/app-releases/read-all/route.ts`
- Create: `app/api/app-releases/[id]/read-stats/route.ts`
- Test: `tests/unit/server/app-release-service.test.ts`

**Interfaces:**
- Consumes: `requirePermission`、`RESOURCE.APP_RELEASE`、`ACTION`、模型 `AppRelease` / `AppReleaseRead`（复合唯一键 `userId_releaseId`）/ `User`（关系 `role` 含 `name`）。
- Produces:
  - `listReleases(user, params: { page: number; pageSize: number; keyword?: string; importantOnly?: boolean })`。
  - `markAllReleasesRead(user: SessionUser): Promise<{ markedCount: number }>`（权限 `APP_RELEASE.READ`；差集批量插入，不改已有 `readAt`）。
  - `getReleaseReadStats(user: SessionUser, releaseId: string): Promise<ReleaseReadStats>`（权限 `APP_RELEASE.UPDATE`；`ReleaseReadStats` 字段见代码）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/server/app-release-service.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  releaseFindMany: vi.fn(async () => [{ id: "r1" }, { id: "r2" }] as Array<{ id: string }>),
  releaseFindFirst: vi.fn(async () => ({ id: "r1" }) as { id: string } | null),
  readFindMany: vi.fn(async () => [{ userId: "u1", readAt: new Date("2026-12-29T01:00:00Z") }] as Array<{ userId: string; readAt: Date }>),
  userFindMany: vi.fn(async () => [{ id: "u1", name: "张三", employeeNo: "E001", role: { name: "管理员" } }, { id: "u2", name: "李四", employeeNo: "E002", role: { name: "销售" } }]),
  userCount: vi.fn(async () => 2),
  createMany: vi.fn(async (args: { data: unknown[] }) => ({ count: args.data.length })),
  audit: vi.fn(),
}));

vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    appRelease: { findMany: mocks.releaseFindMany, findFirst: mocks.releaseFindFirst, count: vi.fn(async () => 2) },
    appReleaseRead: { findMany: mocks.readFindMany, createMany: mocks.createMany, count: vi.fn(async () => 1) },
    user: { findMany: mocks.userFindMany, count: mocks.userCount },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));

import { markAllReleasesRead, getReleaseReadStats, listReleases } from "@/server/services/app-release";
import { _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "u-admin", roleCode: "ADMIN" } as unknown as SessionUser;
const SALES = { id: "u-sales", roleCode: "SALES" } as unknown as SessionUser;

describe("更新日志已读闭环与阅读统计", () => {
  beforeEach(() => { _resetRuntimePermissionsForTests(); vi.clearAllMocks(); });

  it("markAllReleasesRead 只插入未读差集且 skipDuplicates", async () => {
    mocks.readFindMany.mockResolvedValueOnce([{ userId: "x", releaseId: "r1" }] as never);
    const r = await markAllReleasesRead(ADMIN);
    expect(r.markedCount).toBe(1);
    const arg = mocks.createMany.mock.calls[0]?.[0] as { data: Array<{ releaseId: string; userId: string }>; skipDuplicates: boolean };
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data.map((d) => d.releaseId)).toEqual(["r2"]);
  });

  it("getReleaseReadStats 计算已读未读名单，SALES 无权查看", async () => {
    const stats = await getReleaseReadStats(ADMIN, "r1");
    expect(stats.totalUsers).toBe(2);
    expect(stats.readCount).toBe(1);
    expect(stats.unreadCount).toBe(1);
    expect(stats.nonReaders[0]?.employeeNo).toBe("E002");
    expect(mocks.userCount.mock.calls.at(-1)?.[0]).toMatchObject({ where: { status: "ACTIVE", deletedAt: null, isSystem: false } });
    await expect(getReleaseReadStats(SALES, "r1")).rejects.toMatchObject({ status: 403 });
  });

  it("listReleases 接受 importantOnly 参数不报错", async () => {
    const r = await listReleases(SALES, { page: 1, pageSize: 20, keyword: "0.30", importantOnly: true });
    expect(r.total).toBe(2);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/server/app-release-service.test.ts`
Expected: FAIL（`markAllReleasesRead` 等未导出）。

- [ ] **Step 3: 实现 service 与 3 个路由**

1. 修改 `server/services/app-release/index.ts`：
   - `baseWhere(keyword?: string, importantOnly?: boolean)` 的 `OR` 中追加 `{ version: { contains: keyword, mode: "insensitive" as Prisma.QueryMode } }`，`importantOnly` 为 true 时在 `AND` 追加 `{ important: true }`；`listReleases` params 加 `importantOnly?: boolean` 并传给 `baseWhere`。
   - 文件末尾追加：

~~~ts
export async function markAllReleasesRead(user: SessionUser): Promise<{ markedCount: number }> {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.READ);
  const [all, read] = await Promise.all([
    prisma.appRelease.findMany({ where: { deletedAt: null }, select: { id: true } }),
    prisma.appReleaseRead.findMany({ where: { userId: user.id }, select: { releaseId: true } }),
  ]);
  const readSet = new Set(read.map((r) => r.releaseId));
  const missing = all.filter((r) => !readSet.has(r.id));
  if (missing.length === 0) return { markedCount: 0 };
  const res = await prisma.appReleaseRead.createMany({
    data: missing.map((r) => ({ userId: user.id, releaseId: r.id })),
    skipDuplicates: true,
  });
  return { markedCount: res.count };
}

export type ReleaseReadStats = {
  totalUsers: number; readCount: number; unreadCount: number; readRate: number;
  readers: Array<{ id: string; name: string; employeeNo: string; readAt: string }>;
  nonReaders: Array<{ id: string; name: string; employeeNo: string; roleName: string }>;
};

export async function getReleaseReadStats(user: SessionUser, releaseId: string): Promise<ReleaseReadStats> {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.UPDATE);
  const release = await prisma.appRelease.findFirst({ where: { id: releaseId, deletedAt: null }, select: { id: true } });
  if (!release) throw new ApiError(ERROR_CODES.NOT_FOUND, "更新记录不存在", 404);
  const userWhere = { status: "ACTIVE", deletedAt: null, isSystem: false };
  const [totalUsers, users, reads] = await Promise.all([
    prisma.user.count({ where: userWhere }),
    prisma.user.findMany({ where: userWhere, select: { id: true, name: true, employeeNo: true, role: { select: { name: true } } }, orderBy: { employeeNo: "asc" } }),
    prisma.appReleaseRead.findMany({ where: { releaseId }, select: { userId: true, readAt: true } }),
  ]);
  const readMap = new Map(reads.map((r) => [r.userId, r.readAt.toISOString()]));
  const readers: ReleaseReadStats["readers"] = [];
  const nonReaders: ReleaseReadStats["nonReaders"] = [];
  for (const u of users) {
    const at = readMap.get(u.id);
    if (at) readers.push({ id: u.id, name: u.name, employeeNo: u.employeeNo, readAt: at });
    else nonReaders.push({ id: u.id, name: u.name, employeeNo: u.employeeNo, roleName: u.role.name });
  }
  return {
    totalUsers,
    readCount: readers.length,
    unreadCount: nonReaders.length,
    readRate: totalUsers > 0 ? Math.round((readers.length / totalUsers) * 1000) / 10 : 0,
    readers,
    nonReaders,
  };
}
~~~

2. `app/api/app-releases/route.ts` 的 `listQuery` 加 `importantOnly: z.enum(["true", "false"]).optional()`，调用 `listReleases` 时传 `{ ...params, importantOnly: params.importantOnly === "true" }`。
3. 创建 `app/api/app-releases/read-all/route.ts`：`POST` 薄壳（`runWithRequestContext` + `requireSession` + `markAllReleasesRead(user)` + `ok`/`err`）。
4. 创建 `app/api/app-releases/[id]/read-stats/route.ts`：`GET` 薄壳（`await params` 取 `id` → `getReleaseReadStats(user, id)` → `ok`/`err`）。

- [ ] **Step 4: 运行测试并回归原更新日志测试**

Run: `npx vitest run tests/unit/server/app-release-service.test.ts tests/api/app-release.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/app-release/index.ts app/api/app-releases/route.ts app/api/app-releases/read-all/route.ts "app/api/app-releases/[id]/read-stats/route.ts" tests/unit/server/app-release-service.test.ts
git commit -m "feat(release): 更新日志支持全部已读筛选与只读阅读统计"
~~~

---

### Task 4: `/releases` 前端重做——未读闭环、筛选、当前版本与阅读统计

**Files:**
- Modify: `app/(app)/releases/page.tsx`（整体重写，去除原文件 BOM）
- Modify: `components/layout/dashboard-shell.tsx`（如头像下拉 SWR key 与页面不一致则统一为 `"/api/app-releases/latest"`）
- Test: `tests/unit/release/version-match.test.ts`

**Interfaces:**
- Consumes: Task 3 的 API（`GET /api/app-releases?keyword=&importantOnly=&page=&pageSize=`、`POST /api/app-releases/[id]/read`、`POST /api/app-releases/read-all`、`GET /api/app-releases/[id]/read-stats`）。
- Produces:
  - 纯函数 `isSameReleaseVersion(runningVersion: string, releaseVersion: string): boolean`（规范化去掉前导 `v` 和 `+` 后构建后缀，比较 `x.y.z` 三段主版本）从 `lib/shared/release-version.ts` 导出供单测与页面复用。
  - 页面纯函数或 helper 不依赖后端新增写接口（只读）。

- [ ] **Step 1: 查看现有详情内容渲染方式并编写版本匹配测试**

先执行 `sed -n '165,230p' "app/(app)/releases/page.tsx"` 看展开区 `r.content` 现在用什么组件/函数渲染（本仓库 AppRelease.content 是换行文本/Markdown，若原代码直接用 `<Paragraph style={{ whiteSpace: "pre-wrap" }}>{r.content}</Paragraph>` 则新页面同样用 `whiteSpace: "pre-wrap"` 展示，绝不使用未消毒的 `dangerouslySetInnerHTML`）。

创建 `lib/shared/release-version.ts` 的失败测试 `tests/unit/release/version-match.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { isSameReleaseVersion } from "@/lib/shared/release-version";

describe("isSameReleaseVersion", () => {
  it("运行版本带 sha 构建后缀也能匹配 vX.Y.Z", () => {
    expect(isSameReleaseVersion("0.30.0+41c36db.1229", "v0.30.0")).toBe(true);
    expect(isSameReleaseVersion("v0.30.0", "0.30.0")).toBe(true);
    expect(isSameReleaseVersion("0.29.0+41c36db", "v0.30.0")).toBe(false);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/release/version-match.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `release-version.ts` 并重写 `/releases` 页面**

1. 创建 `lib/shared/release-version.ts`：

~~~ts
export function isSameReleaseVersion(runningVersion: string, releaseVersion: string): boolean {
  const norm = (v: string) => v.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const a = norm(runningVersion), b = norm(releaseVersion);
  return Boolean(a && b && a === b);
}
~~~

2. 检查当前前端 `APP_VERSION` 的来源常量（执行 `rg "export const APP_VERSION" lib app` 找到它并从该处 import；若找不到就在页面里用 `process.env.NEXT_PUBLIC_APP_VERSION ?? ""`）。
3. 完整重写 `app/(app)/releases/page.tsx`（`"use client"`，导入 `Page`、`PageHeader`、`formatDateTime`、`isSameReleaseVersion`、`APP_VERSION`）：
   - 状态：`list`、`total`、`loading`、`page`、`pageSize = 20`、`keyword`（输入框受控 + 查询/回车触发）、`importantOnly`（Switch）、`unreadCount`、`expanded`（`Set<string>`）、`statsTarget`（当前打开阅读统计的 release `AppRelease` 或 null）。
   - 权限判断：当前登录用户信息从 `useSession()`（`next-auth/react`）取 `session?.user.permissions` 判断是否有 `APP_RELEASE.UPDATE`（先检查项目其它 client 页面如何获取当前用户权限——执行 `rg "useSession\(" "app/(app)" -g '*.tsx' | head -5` 确认 `SessionUser.permissions` 在 session 上可用；若项目未用 `useSession` 可用 `fetch("/api/auth/me")` 或直接通过 `read-stats` 接口调用是否 403 来决定按钮显隐——**优先用 `useSession`（`next-auth/react`），仓库 NextAuth 已配 session callback 写入 `permissions`**）。
   - SWR 未读数同步：用 `useSWR("/api/app-releases/latest", fetcher)` 获取 `totalPublished - totalRead` 得到 `unreadCount`（与头像下拉共享同一 SWR key），标记已读后调 `mutate("/api/app-releases/latest")` 自动同步两边。
   - 列表加载 `load(p)`：`fetch(\`/api/app-releases?page=\${p}&pageSize=\${pageSize}&keyword=\${encodeURIComponent(keyword.trim())}&importantOnly=\${importantOnly}\`)`，失败 `message.error(j.message)`。
   - 展开行为 `toggle(r)`：若当前未展开且该版本在"未读"集合中（或简单地对每次首次展开都调一次 `POST /api/app-releases/[id]/read`，后端 upsert 幂等无副作用）→ 调 read 接口，`if (j.code === 0) { await mutate("/api/app-releases/latest"); }`。
   - `全部标为已读` 按钮：`unreadCount > 0` 时启用，`onClick` 调 `POST /api/app-releases/read-all` 成功后 `message.success("已全部标为已读")` 并 `await mutate("/api/app-releases/latest")`。
   - 每条卡片：顶部行展示 `important` 红 Tag、`version` 蓝 Tag（等宽字体）、若 `isSameReleaseVersion(APP_VERSION, r.version)` 显示 `<Tag color="green">当前版本</Tag>`、发布时间 `formatDateTime(r.publishedAt)`；右侧若有 `APP_RELEASE.UPDATE` 权限显示按钮`阅读情况`（点击 `setStatsTarget(r)` 打开 Drawer）。展开区显示 `r.content`（`whiteSpace: "pre-wrap"`）与底部来源信息（`r.source === "GIT_COMMITS" ? "自动同步自代码提交" : "历史记录"` + `gitCommitCount` / `gitFrom` / `gitTo` 短 sha，注意扩展前端 `AppRelease` 类型补 `source?: string; gitFrom?: string | null; gitTo?: string | null; gitCommitCount?: number | null`）。分页用 `<Pagination current={page} pageSize={pageSize} total={total} onChange={(p) => load(p)} hideOnSinglePage />`。
   - 阅读统计 Drawer（`open={Boolean(statsTarget)}`，`onClose={() => setStatsTarget(null)}`）：打开时 `useEffect`（依赖 `statsTarget?.id`）请求 `GET /api/app-releases/[id]/read-stats` → 展示 4 个 `Statistic`（应读人数、已读、未读、已读率 %）+ `Progress percent={stats.readRate}` + `Tabs` 两个 Tab：`未读名单（N）`（`Table` 列姓名/工号/角色）与 `已读名单（M）`（列姓名/工号/首次阅读时间）。注意 `read-stats` 接口返回的 `readers/nonReaders` 字段为 Task 3 定义的结构。
   - 样式遵守项目既有变量（`var(--ant-color-bg-container)`、`var(--ant-color-border-secondary)` 等），移动端卡片 padding 收紧、行 `flexWrap: "wrap"`，不用嵌套卡片。

- [ ] **Step 4: 运行版本测试与类型检查**

Run: `npx vitest run tests/unit/release/version-match.test.ts && npx tsc --noEmit`
Expected: PASS，`tsc` 通过。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/release-version.ts app/\(app\)/releases/page.tsx tests/unit/release/version-match.test.ts
git commit -m "feat(release): 更新日志页修复自动标记已读并新增阅读统计视图"
~~~

---

### Task 5: Batch 2 回归检查与收束验证

**Files:**
- Modify: 所有断言旧【系统】菜单结构的测试文件（若有）

**Interfaces:**
- Consumes: 前 4 个 Task 全部产出。

- [ ] **Step 1: 全仓搜索旧菜单结构引用**

Run: `rg -n '消息归档|系统管理|/admin/messages' tests/e2e tests/unit tests/api -g '*.ts'`
逐条判断：接口路径测试（`/api/admin/messages-archive`）保持不动；`tests/api/admin-messages-archive.test.ts` 的 API 鉴权在 Batch 4 才改，本批次不动；若有 E2E 断言侧栏点击"消息归档"或【系统】下包含"更新日志"或"数据字典"，更新为新菜单名（"回收与归档"等，仅改菜单导航路径不断言尚未重做的页面内部按钮）。

- [ ] **Step 2: 跑全量 typecheck、lint 与 Vitest**

Run: `npm run typecheck && npm run lint && npm test`
Expected: 全绿。若 lint 因未使用变量报错，清理本次新增代码中的未用 import/变量（若原代码原本就有的 lint 问题先记录，确认非本次引入）。若 Vitest 有失败，修复至全绿后重跑 `npm test`。

- [ ] **Step 3: Commit 收尾（如有测试回归修复）**

~~~bash
git add tests
git commit -m "test(layout): 同步系统菜单新结构的测试断言" || true
~~~

