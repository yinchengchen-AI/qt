# 系统菜单重构 Batch 3（数据字典与业务参数） Implementation Plan

> **历史快照**：本文是撰写当时的执行计划，保留当时路径、方案与语境，**不代表当前系统规范或待办任务清单**。现行说明见 [文档地图](../../README.md) 与 [项目 README](../../../README.md)，实际行为以当前代码和迁移为准。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 重做数据字典功能（5 可维护/10 系统只读/2 历史归档三组分类、引用计数与停用保护、全量 label 解析、事务批量启停、Excel 导入导出、变更记录）与业务参数在线修改（参数 API、共享参数表单组件，并把全部 `scope=system` 参数接入真实代码消费点免重启生效）。

**Architecture:** `lib/dictionary/registry.ts` 作为类目与业务字段绑定的唯一注册表；展示 label 与下拉 options 分离（下拉只给启用项，展示 label 读含停用项的 `labelMap`）。参数前端用两个通用组件 `ConfigValueInput` 与 `ConfigScopePanel` 承载全部参数类型与保存流程（供 Batch 5 留存年限与 Batch 6 AI 策略直接复用）。

**Tech Stack:** Next.js 16、React 19、Ant Design 6（ProTable / Drawer / Modal / Upload）、exceljs 4.4.0、SWR、Zod、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-29-system-menu-redesign-design.md`

**前置条件:** Batch 1 已完成（`CONFIG_SPECS`、`writeConfigOverrides`、`listConfigsByScope`、`ensureConfigFresh`、`getConfig` 可用；`RESOURCE.SYSTEM_CONFIG` 可用）。

## Global Constraints

- TypeScript；2 空格缩进、单引号；`noUncheckedIndexedAccess`；客户端组件顶部必须 `"use client"`；`useSearchParams` 放在 `<Suspense>` 内使用。
- 权限：字典管理写操作统一走 `requireDictManage`（`SYSTEM_CONFIG` 对应动作 OR 旧 `DICTIONARY` 对应动作；`EXPORT` 只认 `SYSTEM_CONFIG.EXPORT`）；页面菜单可见需 `SYSTEM_CONFIG.READ`。不开放自定义新类目。
- 审计：统一 `audit()`，其落库 `diff` 为 `{ before, after }`；字典审计 `after` 必须包含 `category` 字段；`dictCategory` 过滤路径写 `["after", "category"]`。
- 参数写权限由各 `spec.writePermission` 独立决定（`scope=system` → `SYSTEM_CONFIG.UPDATE`），密钥绝不进参数表。
- 纯业务校验函数（如 `linkage-checks.ts` 的判定函数）不 import `server/*` prisma 模块，只接收可选 `daysOverride` 参数，保持纯函数可单测。
- 每个 Task 独立 commit，不 bump 版本、不部署；本计划收束跑 `npm run typecheck` + `npm run lint` + `npm test`。

---

### Task 1: 字典类目注册表 `registry.ts` 与 `domain.ts` 对齐

**Files:**
- Create: `lib/dictionary/registry.ts`
- Modify: `lib/dictionary/domain.ts`（让 `DICT_META` 的 `readonly/label/description` 与注册表对齐）
- Test: `tests/unit/dictionary/registry.test.ts`

**Interfaces:**
- Consumes: 现有 `DICT_META`（`lib/dictionary/domain.ts` 中 17 个类目）。
- Produces:
  - `DictGroup = "editable" | "system" | "archived"`
  - `DictBinding = { model: "customer" | "contract" | "employeeProfile"; field: "industry" | "sourceChannel" | "serviceType" | "education" | "contractType" }`
  - `DictCategorySpec`（字段见代码）
  - `DICT_CATEGORY_SPECS: Record<string, DictCategorySpec>`（17 个键）
  - `getDictSpec(category: string): DictCategorySpec | undefined`
  - `isDictEditable(category: string): boolean`（仅 `group === "editable"` 为 true）

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/dictionary/registry.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { DICT_CATEGORY_SPECS, getDictSpec, isDictEditable } from "@/lib/dictionary/registry";
import { DICT_META } from "@/lib/dictionary/domain";

describe("字典注册表分组", () => {
  it("共 17 个类目，分组数量为 5 可维护 / 10 系统只读 / 2 历史归档", () => {
    const all = Object.values(DICT_CATEGORY_SPECS);
    expect(all).toHaveLength(17);
    expect(all.filter((s) => s.group === "editable")).toHaveLength(5);
    expect(all.filter((s) => s.group === "system")).toHaveLength(10);
    expect(all.filter((s) => s.group === "archived")).toHaveLength(2);
  });

  it("5 个可维护类目均有明确业务字段绑定，其余均无 binding", () => {
    const expectedBindings: Record<string, { model: string; field: string }> = {
      CUSTOMER_INDUSTRY: { model: "customer", field: "industry" },
      CUSTOMER_SOURCE: { model: "customer", field: "sourceChannel" },
      SERVICE_TYPE: { model: "contract", field: "serviceType" },
      EDUCATION_LEVEL: { model: "employeeProfile", field: "education" },
      CONTRACT_TYPE: { model: "employeeProfile", field: "contractType" },
    };
    for (const [cat, spec] of Object.entries(DICT_CATEGORY_SPECS)) {
      if (spec.group === "editable") {
        expect(isDictEditable(cat)).toBe(true);
        expect(spec.binding).toEqual(expectedBindings[cat]);
      } else {
        expect(isDictEditable(cat)).toBe(false);
        expect(spec.binding).toBeUndefined();
        expect(spec.readonly).toBe(true);
      }
    }
  });

  it("跟进方式/结果标记为历史归档，DICT_META 与注册表 readonly 一致", () => {
    expect(getDictSpec("FOLLOW_METHOD")?.deprecated).toBe(true);
    expect(getDictSpec("FOLLOW_RESULT")?.group).toBe("archived");
    for (const cat of Object.keys(DICT_META)) {
      expect(DICT_META[cat]!.readonly).toBe(DICT_CATEGORY_SPECS[cat]?.readonly);
    }
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/dictionary/registry.test.ts`
Expected: FAIL（`@/lib/dictionary/registry` 不存在）。

- [ ] **Step 3: 实现 registry 并同步 domain.ts**

创建 `lib/dictionary/registry.ts`：

```ts
export type DictGroup = "editable" | "system" | "archived";

export type DictBinding = {
  model: "customer" | "contract" | "employeeProfile";
  field: "industry" | "sourceChannel" | "serviceType" | "education" | "contractType";
};

export type DictCategorySpec = {
  category: string;
  label: string;
  group: DictGroup;
  readonly: boolean;
  deprecated?: boolean;
  shape: "table" | "tree";
  description: string;
  readonlyReason?: string;
  binding?: DictBinding;
};

const ENUM_REASON = "由系统枚举代码与后端 Zod 校验共同约束，修改代码枚举后自动同步展示，不支持页面编辑";

export const DICT_CATEGORY_SPECS: Record<string, DictCategorySpec> = {
  CUSTOMER_INDUSTRY: { category: "CUSTOMER_INDUSTRY", label: "客户行业", group: "editable", readonly: false, shape: "table", description: "客户所属行业（客户新增/编辑表单与列表筛选），存值于 Customer.industry", binding: { model: "customer", field: "industry" } },
  CUSTOMER_SOURCE: { category: "CUSTOMER_SOURCE", label: "客户来源", group: "editable", readonly: false, shape: "table", description: "客户获取渠道（客户表单与筛选），存值于 Customer.sourceChannel", binding: { model: "customer", field: "sourceChannel" } },
  SERVICE_TYPE: { category: "SERVICE_TYPE", label: "服务类型", group: "editable", readonly: false, shape: "table", description: "业务合同服务类型（合同表单与筛选、统计报表），存值于 Contract.serviceType；LEGACY-* 前缀项为历史迁移数据", binding: { model: "contract", field: "serviceType" } },
  EDUCATION_LEVEL: { category: "EDUCATION_LEVEL", label: "最高学历", group: "editable", readonly: false, shape: "table", description: "员工档案最高学历字段下拉，存值于 EmployeeProfile.education", binding: { model: "employeeProfile", field: "education" } },
  CONTRACT_TYPE: { category: "CONTRACT_TYPE", label: "员工合同类型（员工档案）", group: "editable", readonly: false, shape: "table", description: "员工劳动合同性质（劳动/劳务/实习等），存值于 EmployeeProfile.contractType；非业务销售合同类型", binding: { model: "employeeProfile", field: "contractType" } },

  CUSTOMER_TYPE: { category: "CUSTOMER_TYPE", label: "客户类型", group: "system", readonly: true, shape: "table", description: "客户类型（企业/政府等）", readonlyReason: ENUM_REASON },
  CUSTOMER_SCALE: { category: "CUSTOMER_SCALE", label: "客户规模", group: "system", readonly: true, shape: "table", description: "客户规模（大/中/小/微）", readonlyReason: ENUM_REASON },
  CONTRACT_PAYMENT_METHOD: { category: "CONTRACT_PAYMENT_METHOD", label: "合同付款方式", group: "system", readonly: true, shape: "table", description: "合同付款方式枚举", readonlyReason: ENUM_REASON },
  INVOICE_TYPE: { category: "INVOICE_TYPE", label: "发票类型", group: "system", readonly: true, shape: "table", description: "发票类型枚举", readonlyReason: ENUM_REASON },
  PAYMENT_RECEIVE_METHOD: { category: "PAYMENT_RECEIVE_METHOD", label: "收款方式", group: "system", readonly: true, shape: "table", description: "回款收款方式枚举", readonlyReason: ENUM_REASON },
  REVIEW_ACTION: { category: "REVIEW_ACTION", label: "审批动作", group: "system", readonly: true, shape: "table", description: "审批动作代码枚举", readonlyReason: ENUM_REASON },
  CONTRACT_STATUS: { category: "CONTRACT_STATUS", label: "合同状态", group: "system", readonly: true, shape: "table", description: "合同状态机状态（草稿/生效/完结）", readonlyReason: "由合同状态机代码驱动（DRAFT/ACTIVE/CLOSED），仅供查看" },
  INVOICE_STATUS: { category: "INVOICE_STATUS", label: "开票状态", group: "system", readonly: true, shape: "table", description: "发票状态机状态", readonlyReason: "由发票状态机代码驱动（含作废/红冲），仅供查看" },
  PAYMENT_STATUS: { category: "PAYMENT_STATUS", label: "回款状态", group: "system", readonly: true, shape: "table", description: "回款状态机状态", readonlyReason: "由回款状态机代码驱动，仅供查看" },
  REGION: { category: "REGION", label: "行政区域", group: "system", readonly: true, shape: "tree", description: "全国省市区行政树", readonlyReason: "由区域同步迁移脚本统一管理，页面仅提供树形只读查看" },

  FOLLOW_METHOD: { category: "FOLLOW_METHOD", label: "跟进方式", group: "archived", readonly: true, deprecated: true, shape: "table", description: "历史跟进功能遗留数据", readonlyReason: "客户跟进（FollowUp）功能已于 2026-06 下线，字典仅供历史查阅，不再支持维护" },
  FOLLOW_RESULT: { category: "FOLLOW_RESULT", label: "跟进结果", group: "archived", readonly: true, deprecated: true, shape: "table", description: "历史跟进功能遗留数据", readonlyReason: "客户跟进（FollowUp）功能已于 2026-06 下线，字典仅供历史查阅，不再支持维护" }
};

export function getDictSpec(category: string): DictCategorySpec | undefined {
  return DICT_CATEGORY_SPECS[category];
}

export function isDictEditable(category: string): boolean {
  return DICT_CATEGORY_SPECS[category]?.group === "editable";
}
```

在 `lib/dictionary/domain.ts` 中，将 `DICT_META` 改为基于原字面量覆盖派生（在文件末尾原 `DICT_META` 定义之后追加循环覆盖 `readonly`、`label`、`description`，避免改动原对象引发其它 import 差异）：

```ts
import { DICT_CATEGORY_SPECS } from "./registry";

for (const [cat, spec] of Object.entries(DICT_CATEGORY_SPECS)) {
  if (DICT_META[cat]) {
    DICT_META[cat] = {
      ...DICT_META[cat],
      readonly: spec.readonly,
      label: spec.label === "员工合同类型（员工档案）" ? "员工合同类型" : spec.label,
      description: spec.description
    };
  }
}
```

注意：`FOLLOW_METHOD` / `FOLLOW_RESULT` 原本 `readonly: false`，上面循环会把 `DICT_META` 的 `readonly` 同步为 `true`（符合归档只读预期）；若有旧单测断言这两个类目可写（之前查过 `tests/unit` 字典测试只测 `CONTRACT_STATUS` 只读，跑一下验证）。

- [ ] **Step 4: 运行测试并回归原字典测试**

Run: `npx vitest run tests/unit/dictionary/registry.test.ts tests/unit/server/dictionary-readonly.test.ts`（若第二个文件名不同，用 `rg --files tests/unit | rg dict` 找出只读字典测试一起跑）
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add lib/dictionary/registry.ts lib/dictionary/domain.ts tests/unit/dictionary/registry.test.ts
git commit -m "feat(dictionary): 新增字典类目注册表并划分可维护/系统/归档三组"
```

---

### Task 2: 字典 `requireDictManage` 权限、全量 labelMap 接口与 `dictCategory` 过滤

**Files:**
- Modify: `server/services/admin/dictionary.ts`
- Modify: `app/api/dictionaries/route.ts`
- Modify: `server/services/admin/operation-log.ts`（仅最小追加 `dictCategory` 支持）
- Modify: `app/api/operation-logs/route.ts` 与 `export/route.ts`（zod 加 `dictCategory`）
- Modify: `lib/client/dict-client.ts`
- Test: `tests/unit/dictionary/dict-manage-permissions.test.ts` 与 `tests/unit/dictionary/dict-where.test.ts`

**Interfaces:**
- Consumes: `isDictEditable`（Task 1）、`hasPermission`、`RESOURCE.SYSTEM_CONFIG`。
- Produces:
  - `requireDictManage(actor: SessionUser, action: Action): Promise<void>`（`SYSTEM_CONFIG.<action>` 通过；`action !== EXPORT` 时 `DICTIONARY.<action>` 也通过；否则 403）。
  - `getDictLabelMap(_user: SessionUser, category: string): Promise<Record<string, string>>`（含停用全部 `{code: label}`，直接作为 `ok(map)` 的 `data`）。
  - 前端 `useDictLabelMap(category: string): Record<string, string>`。
  - `buildOperationLogWhere` 在 `dictCategory` 非空时追加 `AND` 项（`path: ["after", "category"]`）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/dictionary/dict-manage-permissions.test.ts`：

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(async () => [] as Array<{ code: string; label: string }>),
  create: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: { dictionary: { findUnique: mocks.findUnique, findMany: mocks.findMany, create: mocks.create, update: mocks.update } },
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn(async () => ({})) }));

import { requireDictManage, getDictLabelMap, createDict, updateDict, softDisableDict } from "@/server/services/admin/dictionary";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const OPS = { id: "u-ops", roleCode: "OPS" } as unknown as SessionUser;
const ADMIN = { id: "u-admin", roleCode: "ADMIN" } as unknown as SessionUser;

describe("字典管理权限与全量 labelMap", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
  });

  it("SYSTEM_CONFIG 与旧 DICTIONARY 权限均可通过，EXPORT 只认 SYSTEM_CONFIG.EXPORT", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.UPDATE] }]);
    await expect(requireDictManage(OPS, ACTION.UPDATE)).resolves.toBeUndefined();
    await expect(requireDictManage(OPS, ACTION.CREATE)).rejects.toMatchObject({ status: 403 });
    await expect(requireDictManage(OPS, ACTION.EXPORT)).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.UPDATE] }]);
    await expect(requireDictManage(OPS, ACTION.UPDATE)).resolves.toBeUndefined();
    await expect(requireDictManage(OPS, ACTION.CREATE)).rejects.toMatchObject({ status: 403 });
  });

  it("softDisableDict 卡 DELETE 权限且 archived 类目拒写", async () => {
    mocks.findUnique.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "A", label: "化工", isActive: true });
    mocks.update.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", isActive: false });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.UPDATE] }]);
    await expect(softDisableDict(OPS, "d1")).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.DELETE] }]);
    await expect(softDisableDict(OPS, "d1")).resolves.toMatchObject({ isActive: false });
    mocks.findUnique.mockResolvedValue({ id: "f1", category: "FOLLOW_METHOD", isActive: true, label: "拜访" });
    await expect(createDict(ADMIN, { category: "FOLLOW_METHOD", code: "NEW1", label: "新方式" })).rejects.toMatchObject({ status: 403 });
    await expect(updateDict(ADMIN, "f1", { label: "改名" })).rejects.toMatchObject({ status: 403 });
  });

  it("getDictLabelMap 不过滤 isActive", async () => {
    mocks.findMany.mockResolvedValueOnce([{ code: "SAFETY", label: "安全咨询新名" }, { code: "OLD_OFF", label: "已停用项" }]);
    const map = await getDictLabelMap(OPS, "SERVICE_TYPE");
    expect(map).toEqual({ SAFETY: "安全咨询新名", OLD_OFF: "已停用项" });
    expect(mocks.findMany.mock.calls.at(-1)?.[0]).toMatchObject({ where: { category: "SERVICE_TYPE" } });
  });
});
```

创建 `tests/unit/dictionary/dict-where.test.ts`：

```ts
import { describe, it, expect } from "vitest";
import { buildOperationLogWhere } from "@/server/services/admin/operation-log";

describe("buildOperationLogWhere dictCategory", () => {
  it("生成 after.category JSON 路径条件", () => {
    const w = buildOperationLogWhere({ dictCategory: "CUSTOMER_INDUSTRY", action: "DICTIONARY_UPDATE" });
    expect(w.action).toBe("DICTIONARY_UPDATE");
    expect(w.AND).toEqual(expect.arrayContaining([
      { entity: "Dictionary" },
      { diff: { path: ["after", "category"], equals: "CUSTOMER_INDUSTRY" } },
    ]));
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/dictionary/dict-manage-permissions.test.ts tests/unit/dictionary/dict-where.test.ts`
Expected: FAIL（函数未导出）。

- [ ] **Step 3: 实现修改**

1. `server/services/admin/dictionary.ts`（import 补 `hasPermission`、`type Action` 和 `isDictEditable`）新增导出并替换原权限调用：

```ts
export async function requireDictManage(actor: SessionUser, action: Action): Promise<void> {
  const resourceOk = hasPermission(actor.roleCode, RESOURCE.SYSTEM_CONFIG, action);
  const legacyOk = action !== ACTION.EXPORT && hasPermission(actor.roleCode, RESOURCE.DICTIONARY, action);
  if (!resourceOk && !legacyOk) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, `无权限执行字典 ${action} 操作`, 403);
  }
}

export async function getDictLabelMap(_user: SessionUser, category: string): Promise<Record<string, string>> {
  const rows = await prisma.dictionary.findMany({
    where: { category },
    select: { code: true, label: true },
    orderBy: [{ sort: "asc" }, { code: "asc" }],
  });
  const map: Record<string, string> = {};
  for (const r of rows) map[r.code] = r.label;
  return map;
}
```

   - `assertWritableCategory` 改为检查 `isDictEditable(cat)`（不满足抛 403）。
   - `listAll`（READ）、`getDict`（READ）、`createDict`（CREATE）、`updateDict`（UPDATE）、`softDisableDict`（DELETE）、`reorder`（UPDATE）入口的 `requirePermission` 改为 `await requireDictManage(actor或user, 对应ACTION)`。
   - 审计 `after` 补 `category`：`updateDict` 的 `after` 加 `category: existing.category`；`softDisableDict` 加 `after: { category: existing.category, isActive: false }`；`reorder` 的 `after` 改为 `{ count: items.length, category: rows[0]?.category ?? null }`。

2. `app/api/dictionaries/route.ts` 在 `legacyQuery` 分支之前加：

```ts
      if (sp.view === "labelMap") {
        const { category } = legacyQuery.parse(sp);
        return ok(await getDictLabelMap(user, category));
      }
```

3. `server/services/admin/operation-log.ts` 的 `OperationLogQuery` 加 `dictCategory?: string;`，`buildOperationLogWhere` 返回对象末尾加：

```ts
    ...(p.dictCategory
      ? { AND: [{ entity: "Dictionary" }, { diff: { path: ["after", "category"], equals: p.dictCategory } }] }
      : {}),
```

   并在两个 operation-logs 路由 zod 加 `dictCategory: z.string().trim().min(1).max(60).optional(),`。

4. `lib/client/dict-client.ts` 末尾新增 `useDictLabelMap`，并在 `refreshDict` 末尾追加 `await mutate(["dict-label-map", category]);`：

```ts
export function useDictLabelMap(category: string): Record<string, string> {
  const { data } = useSWR<Record<string, string>>(
    category ? ["dict-label-map", category] : null,
    async () => {
      const res = await fetch(`/api/dictionaries?view=labelMap&category=${encodeURIComponent(category)}`, { credentials: "include" });
      const j = await res.json();
      return j.code === 0 && j.data ? (j.data as Record<string, string>) : {};
    },
    { revalidateOnFocus: false }
  );
  return data ?? {};
}
```

- [ ] **Step 4: 运行测试并回归**

Run: `npx vitest run tests/unit/dictionary/ tests/unit/server/dictionary-readonly.test.ts tests/unit/server/operation-log-where.test.ts && npx tsc --noEmit`
Expected: PASS（若 `dictionary-readonly.test.ts` mock 差异失败，仅调整测试 mock 不改业务断言意图）。

- [ ] **Step 5: Commit**

```bash
git add server/services/admin/dictionary.ts server/services/admin/operation-log.ts app/api/dictionaries/route.ts app/api/operation-logs/route.ts app/api/operation-logs/export/route.ts lib/client/dict-client.ts tests/unit/dictionary/dict-manage-permissions.test.ts tests/unit/dictionary/dict-where.test.ts
git commit -m "feat(dictionary): 字典权限收口 SYSTEM_CONFIG 并新增全量 labelMap 接口"
```

---

### Task 3: 类目汇总、引用计数（`/usages`）与批量事务启停

**Files:**
- Modify: `server/services/admin/dictionary.ts`
- Create: `app/api/dictionaries/[id]/usages/route.ts`
- Create: `app/api/dictionaries/batch-status/route.ts`
- Modify: `app/api/dictionaries/route.ts`（`view=summary` 分支）
- Test: `tests/unit/dictionary/dict-usages-batch.test.ts`

**Interfaces:**
- Consumes: `getDictSpec`、`DICT_CATEGORY_SPECS`（Task 1）、`requireDictManage`（Task 2）。
- Produces:
  - `getDictSummary(user): Promise<Array<{ category: string; label: string; group: DictGroup; readonly: boolean; deprecated: boolean; total: number; activeCount: number }>>`（一次 `groupBy` 计算，禁止 17 次查询）。
  - `getDictUsages(user, id, params: { page: number; pageSize: number }): Promise<{ total: number; list: Array<{ id: string; title: string; subtitle: string; href: string }> }>`。
  - `batchSetDictStatus(actor, ids: string[], isActive: boolean): Promise<{ updated: number; isActive: boolean }>`（要求同属一个可维护 category，事务更新 + 审计）。
  - `listAll` 分页分支对 `editable` 行附加 `usageCount`，非 editable 行附 `usageCount: null`。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/dictionary/dict-usages-batch.test.ts`：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  dictFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  dictFindUnique: vi.fn(),
  dictGroupBy: vi.fn(async () => [{ category: "CUSTOMER_INDUSTRY", isActive: true, _count: { _all: 3 } }, { category: "CUSTOMER_INDUSTRY", isActive: false, _count: { _all: 1 } }]),
  dictUpdateMany: vi.fn(async () => ({ count: 2 })),
  customerGroupBy: vi.fn(async () => [{ industry: "CHEM", _count: { _all: 5 } }]),
  customerFindMany: vi.fn(async () => [{ id: "c1", name: "化工客户", code: "KH001" }]),
  customerCount: vi.fn(async () => 5),
  txUpdateMany: vi.fn(async () => ({ count: 2 })),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    dictionary: { findMany: mocks.dictFindMany, findUnique: mocks.dictFindUnique, groupBy: mocks.dictGroupBy, updateMany: mocks.dictUpdateMany },
    customer: { groupBy: mocks.customerGroupBy, findMany: mocks.customerFindMany, count: mocks.customerCount },
    contract: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    employeeProfile: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({ dictionary: { updateMany: mocks.txUpdateMany } })),
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

import { getDictSummary, getDictUsages, batchSetDictStatus, listAll } from "@/server/services/admin/dictionary";
import { _resetRuntimePermissionsForTests, RESOURCE, ACTION, setRuntimePermissions } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const OPS = { id: "ops-1", roleCode: "OPS" } as unknown as SessionUser;

describe("字典汇总、引用计数与批量启停", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.CREATE, ACTION.UPDATE] }]);
  });

  it("getDictSummary 返回 17 个类目且一次 groupBy 聚合", async () => {
    const list = await getDictSummary(OPS);
    expect(list).toHaveLength(17);
    expect(list.find((x) => x.category === "CUSTOMER_INDUSTRY")).toMatchObject({ total: 4, activeCount: 3, group: "editable" });
    expect(mocks.dictGroupBy).toHaveBeenCalledTimes(1);
  });

  it("listAll 对可维护类目附加 usageCount", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM", label: "化工", sort: 0, isActive: true },
      { id: "d2", category: "CUSTOMER_INDUSTRY", code: "MED", label: "医药", sort: 1, isActive: true },
    ]);
    const res = await listAll(OPS, { category: "CUSTOMER_INDUSTRY", includeInactive: true, page: 1, pageSize: 20 });
    const rows = res.list as Array<Record<string, unknown>>;
    expect(rows[0]?.usageCount).toBe(5);
    expect(rows[1]?.usageCount).toBe(0);
  });

  it("getDictUsages 返回业务跳转链接", async () => {
    mocks.dictFindUnique.mockResolvedValueOnce({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM", label: "化工" });
    const r = await getDictUsages(OPS, "d1", { page: 1, pageSize: 20 });
    expect(r.total).toBe(5);
    expect(r.list[0]).toMatchObject({ title: "化工客户", href: "/customers/c1" });
  });

  it("batchSetDictStatus 混入只读类目 ID 时整体拒绝且不写库", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
      { id: "d2", category: "CONTRACT_STATUS", code: "DRAFT" },
    ]);
    await expect(batchSetDictStatus(OPS, ["d1", "d2"], false)).rejects.toMatchObject({ status: 400 });
    expect(mocks.txUpdateMany).not.toHaveBeenCalled();
  });

  it("batchSetDictStatus 单类目合法时事务批量更新并审计", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
      { id: "d3", category: "CUSTOMER_INDUSTRY", code: "MED" },
    ]);
    mocks.txUpdateMany.mockResolvedValueOnce({ count: 2 });
    const r = await batchSetDictStatus(OPS, ["d1", "d3"], false);
    expect(r).toEqual({ updated: 2, isActive: false });
    expect(mocks.audit).toHaveBeenCalled();
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/dictionary/dict-usages-batch.test.ts`
Expected: FAIL（函数未定义）。

- [ ] **Step 3: 实现 service 与路由**

1. 在 `server/services/admin/dictionary.ts` import `getDictSpec, DICT_CATEGORY_SPECS, type DictGroup` 并追加：
   - `getDictSummary(user)`：`requireDictManage(user, ACTION.READ)`；`const groups = await prisma.dictionary.groupBy({ by: ["category", "isActive"], _count: { _all: true } })`；在 Map 里按 category 累加 total/activeCount，按 `Object.values(DICT_CATEGORY_SPECS)` 顺序 map 返回对象（`deprecated: Boolean(spec.deprecated)`）。
   - 私有 helper `countUsagesByCode(category: string, codes: string[]): Promise<Record<string, number>>`：取 `getDictSpec(category)?.binding`，无 binding 或 codes 为空返回 `{}`；按 `binding.model` 选 `prisma.customer` / `prisma.contract` / `prisma.employeeProfile` 执行 `groupBy({ by: [binding.field], where: whereForModel, _count: { _all: true } })`（`customer`/`contract` 的 `where` 为 `{ [binding.field]: { in: codes }, deletedAt: null }`，`employeeProfile` 额外加 `user: { deletedAt: null }`），组装 `{ [code]: count }`（动态字段名的 Prisma 类型可用显式 as 断言收窄到对应模型的 `groupBy` 签名）。
   - `listAll` 的返回 `list` 改为：若 `category` 且 `isDictEditable(category)`，调 `countUsagesByCode` 合并 `{ ...r, usageCount: counts[r.code] ?? 0 }`；否则 `list.map(r => ({ ...r, usageCount: null }))`。
   - `getDictUsages`：查 `dict.findUnique`（无则 404），取 `binding`（无则 `{ total: 0, list: [] }`），按分页 `findMany`（`orderBy: { createdAt: "desc" }`）+ `count` 查对应模型（`employeeProfile` 用 `include: { user: { select: { id: true, name: true, employeeNo: true } } }` 映射 `{ title: user.name, subtitle: "工号 " + user.employeeNo, href: "/admin/users/" + user.id }`；`customer` 映射 `{ title: name, subtitle: "客户编号 " + code, href: "/customers/" + id }`；`contract` 映射 `{ title: contractNo + " · " + title, subtitle: "合同状态 " + status, href: "/contracts/" + id }`）。
   - `batchSetDictStatus`：`requireDictManage(actor, ACTION.UPDATE)`；`uniqueIds = [...new Set(ids)]`（空或 >200 抛 400）；查行列表，长度不等或任一 `!isDictEditable(r.category)` 或 `category` 不唯一抛 400；`$transaction` 内 `tx.dictionary.updateMany` 并用 `audit(tx, { actorId: actor.id, action: isActive ? "DICT_BATCH_ENABLE" : "DICT_BATCH_DISABLE", entity: "Dictionary", entityId: category, after: { category, ids: uniqueIds, isActive } })` 写审计；返回 `{ updated: res.count, isActive }`。
   - 检查 `lib/operation-log/format.ts` 的 `entityHref` 对 `Dictionary`：确保返回 `"/admin/dictionaries"`（若原本拼详情路径改为固定列表页，避免跳转 404）。

2. 路由：
   - 创建 `app/api/dictionaries/[id]/usages/route.ts`：`GET` 解析 `page/pageSize`（默认 1/20，上限 100）调 `getDictUsages`。
   - 创建 `app/api/dictionaries/batch-status/route.ts`：`POST` 用 `z.object({ ids: z.array(z.string().min(1)).min(1).max(200), isActive: z.boolean() })` 校验 body 后调 `batchSetDictStatus`。
   - `app/api/dictionaries/route.ts` 在 `labelMap` 分支旁加：`if (sp.view === "summary") return ok(await getDictSummary(user));`（import 补 `getDictSummary`）。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/dictionary/ && npx tsc --noEmit`
Expected: 全部 PASS，`tsc` 通过。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/admin/dictionary.ts app/api/dictionaries/route.ts "app/api/dictionaries/[id]/usages/route.ts" app/api/dictionaries/batch-status/route.ts lib/operation-log/format.ts tests/unit/dictionary/dict-usages-batch.test.ts
git commit -m "feat(dictionary): 新增类目汇总、业务引用计数与事务批量启停"
~~~

---

### Task 4: 全量 label 渲染接入与已停用值编辑保护

**Files:**
- Create: `lib/shared/dict-options.ts`（纯函数：`resolveDictLabel` 与 `withInactiveCurrentOption`）
- Modify: `app/(app)/contracts/[id]/page.tsx`（服务类型用 labelMap 渲染）
- Modify: `server/services/statistics/index.ts`（两处 `dictRows` 去 `isActive: true` 过滤并统一 fallback）
- Modify: `app/(app)/customers/[id]/page.tsx`、`app/(app)/customers/page.tsx`、`app/(app)/admin/users/[id]/page.tsx`（展示 label 改 `useDictLabelMap`）
- Modify: `app/(app)/customers/_components/customer-form.tsx`、`app/(app)/admin/users/[id]/_components/profile-wizard.tsx`、`app/(app)/contracts/new/page.tsx`、`app/(app)/contracts/[id]/edit/page.tsx`（已停用当前值 Select option 保护）
- Modify: `server/services/contract/crud.ts`（`assertServiceTypeInDict` 增加已停用校验但保留编辑原值）
- Test: `tests/unit/dictionary/dict-label-options.test.ts`

**Interfaces:**
- Consumes: `useDictLabelMap`、`useDict`（`lib/client/dict-client.ts`）。
- Produces:
  - `resolveDictLabel(code: string | null | undefined, labelMap: Record<string, string>, fallback?: (c: string) => string): string`（`!code` 返回 `"—"`；`labelMap[code] ?? fallback?.(code) ?? code`）。
  - `withInactiveCurrentOption<T extends { value: string; label: string; disabled?: boolean }>(options: T[], currentValue: string | undefined | null, labelMap: Record<string, string>): T[]`（当 `currentValue` 非空且不在 `options` 中且 `labelMap[currentValue]` 存在时，追加 `{ value: currentValue, label: labelMap[currentValue] + "（已停用）", disabled: true }`，否则原样返回 `options`）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/dictionary/dict-label-options.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { resolveDictLabel, withInactiveCurrentOption } from "@/lib/shared/dict-options";

describe("全量 label 解析与停用当前值保护", () => {
  it("resolveDictLabel 优先 labelMap（含已停用），回退静态函数再回退原 code", () => {
    const map = { OFF_1: "历史已停用中文名" };
    expect(resolveDictLabel("OFF_1", map, () => "静态名")).toBe("历史已停用中文名");
    expect(resolveDictLabel("ACTIVE_1", map, () => "静态名")).toBe("静态名");
    expect(resolveDictLabel("UNKNOWN", {}, () => "静态名")).toBe("UNKNOWN");
    expect(resolveDictLabel(null, {})).toBe("—");
  });

  it("withInactiveCurrentOption 仅在当前值已不在启用下拉且 labelMap 有名时追加禁用项", () => {
    const opts = [{ value: "A", label: "启用A" }];
    const merged = withInactiveCurrentOption(opts, "B", { B: "旧值B" });
    expect(merged).toHaveLength(2);
    expect(merged[1]).toEqual({ value: "B", label: "旧值B（已停用）", disabled: true });
    expect(withInactiveCurrentOption(opts, "A", {})).toBe(opts);
    expect(withInactiveCurrentOption(opts, "NEW", {})).toBe(opts);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/dictionary/dict-label-options.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现纯函数并替换各展示与表单点**

1. 创建 `lib/shared/dict-options.ts`：

~~~ts
export function resolveDictLabel(
  code: string | null | undefined,
  labelMap: Record<string, string>,
  fallback?: (c: string) => string
): string {
  if (!code) return "—";
  return labelMap[code] ?? fallback?.(code) ?? code;
}

export function withInactiveCurrentOption<T extends { value: string; label: string; disabled?: boolean }>(
  options: T[],
  currentValue: string | undefined | null,
  labelMap: Record<string, string>
): T[] {
  if (!currentValue) return options;
  if (options.some((o) => o.value === currentValue)) return options;
  const label = labelMap[currentValue];
  if (!label) return options;
  return [...options, { value: currentValue, label: `${label}（已停用）`, disabled: true } as T];
}
~~~

2. 服务端统计 `server/services/statistics/index.ts`：
   - 文件顶部 import 加 `import { SERVICE_TYPE_MAP } from "@/lib/shared/enum-maps";`（确认 `enum-maps.ts` 导出 `SERVICE_TYPE_MAP`，前面核实存在）。
   - 两处 `where: { category: "SERVICE_TYPE", isActive: true }` 改为 `where: { category: "SERVICE_TYPE" }`。
   - 两处 label 赋值改为 `dictMap.get(code) ?? SERVICE_TYPE_MAP[code] ?? code`（第 1206 行 `const svcLabel = dictMap.get(svcCode) ?? SERVICE_TYPE_MAP[svcCode] ?? svcCode;`；第 1686 行 `dictMap.get(c.serviceType) ?? SERVICE_TYPE_MAP[c.serviceType] ?? c.serviceType`）。

3. 合同详情与展示页面（均为 `"use client"` 组件）：
   - `app/(app)/contracts/[id]/page.tsx`：import `useDictLabelMap`（若已有 `lib/client/dict-client` import 则合并），在组件内调 `const serviceTypeLabelMap = useDictLabelMap("SERVICE_TYPE");`，把第 451 行 `render: (v: unknown) => serviceTypeLabel(v)` 改为 `render: (v: unknown) => resolveDictLabel(v as string, serviceTypeLabelMap, (c) => serviceTypeLabel(c))`（import `resolveDictLabel`；若页面其它地方也调 `serviceTypeLabel` 显示服务类型，grep 一并换成 `resolveDictLabel`）。
   - `app/(app)/customers/[id]/page.tsx`：加 `const industryLabelMap = useDictLabelMap("CUSTOMER_INDUSTRY"); const sourceLabelMap = useDictLabelMap("CUSTOMER_SOURCE");`，第 79-80 行改为 `data.industry ? resolveDictLabel(data.industry, industryLabelMap) : "—"` 与 `sourceChannel` 同理（若页面内还用 `industryDict.find(...)` 渲染其它 label 一并替换）。
   - `app/(app)/customers/page.tsx`：`industryDict` 仍用于筛选 `valueEnum`（第 251 行），但列表列展示行业 label 的地方若有 `.find` 改查 `industryLabelMap`（先 `rg -n "industryDict" "app/(app)/customers/page.tsx"` 查看全部用法）。
   - `app/(app)/admin/users/[id]/page.tsx`：第 58-59 行旁加 `educationLabelMap = useDictLabelMap("EDUCATION_LEVEL")`、`contractTypeLabelMap = useDictLabelMap("CONTRACT_TYPE")`，第 162-163 行 `educationLabel` 改用 `resolveDictLabel(code, educationLabelMap)`；grep `contractTypeDict` 展示用法一并替换（`contractTypeDict` 若还用于下拉过滤可保留对应变量但列表展示用 labelMap）。

4. 表单 Select 已停用当前值保护（`options` 用 `withInactiveCurrentOption` 包裹，`labelMap` 用 `useDictLabelMap`）：
   - `customer-form.tsx`：对 `industry`、`sourceChannel` 两个 Select（找到其 `options={...}` 属性行）包 `withInactiveCurrentOption(原options表达式, form.getFieldValue(...) 或受控值变量, 对应 labelMap)`——先读表单控件写法（若为受控 Form.Item 无直接 current 变量，使用 antd Form 的 `useWatch("industry", form)` 获取当前值）。
   - `profile-wizard.tsx`：对 `education` 与 `contractType` 两个字典 Select 用 `useWatch` 当前值 + `withInactiveCurrentOption` 同样处理。
   - `contracts/new/page.tsx` 与 `contracts/[id]/edit/page.tsx`：对 `serviceType` Select 的 `options`（或 `groupDictByLegacy` 分组 options 场景：`groupDictByLegacy` 返回分组结构时，把追加禁用项放进第一个分组的 `options` 末尾或平铺处理——`groupDictByLegacy` 仅 SERVICE_TYPE 用到，写一个小 helper `appendDisabledOptionToGroups(groups, opt)` 在 `dict-options.ts` 实现并加进上面的单测）包保护。

5. `server/services/contract/crud.ts` 的 `assertServiceTypeInDict` 改为（约 219 行）：

~~~ts
async function assertServiceTypeInDict(code: string, previousCode?: string): Promise<void> {
  const st = await prisma.dictionary.findUnique({ where: { category_code: { category: "SERVICE_TYPE", code } } });
  if (!st) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `服务类型 ${code} 不在数据字典中`, 400);
  if (!st.isActive && code !== previousCode) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `服务类型「${st.label}」已停用，新建或变更时不可选用`, 400);
  }
}
~~~

   更新调用处（约第 376 行 `updateContract` 中）：读取该函数上方已查出的当前合同记录变量名（执行 `sed -n '330,378p' server/services/contract/crud.ts` 确认变量名，通常为 `existing` 或 `current`），传 `await assertServiceTypeInDict(input.serviceType, 当前记录.serviceType)`；create 处（约 243 行）保持 `await assertServiceTypeInDict(input.serviceType)`（`previousCode` 为 undefined，已停用 code 不可用于新建）。

- [ ] **Step 4: 运行测试与合同相关回归**

Run: `npx vitest run tests/unit/dictionary/dict-label-options.test.ts tests/api/contract-create-validation.test.ts tests/api/contract-update-validation.test.ts && npx tsc --noEmit`
Expected: 全部 PASS（如有旧测试向已停用服务类型新建合同期望 200，检查是否为刻意测 LEGACY 启用项——仅更新与新规则冲突的断言）。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/dict-options.ts "app/(app)/contracts/[id]/page.tsx" server/services/statistics/index.ts "app/(app)/customers/[id]/page.tsx" "app/(app)/customers/page.tsx" "app/(app)/admin/users/[id]/page.tsx" "app/(app)/customers/_components/customer-form.tsx" "app/(app)/admin/users/[id]/_components/profile-wizard.tsx" "app/(app)/contracts/new/page.tsx" "app/(app)/contracts/[id]/edit/page.tsx" server/services/contract/crud.ts tests/unit/dictionary/dict-label-options.test.ts
git commit -m "feat(dictionary): 全局 label 改走全量字典映射并保护停用当前值编辑"
~~~

---

### Task 5: 字典 Excel 导入导出与模板（后端）

**Files:**
- Create: `server/services/admin/dictionary-import.ts`（导入导出独立文件，保持 `dictionary.ts` 聚焦）
- Create: `app/api/dictionaries/export/route.ts`
- Create: `app/api/dictionaries/import-template/route.ts`
- Create: `app/api/dictionaries/import/preview/route.ts`
- Create: `app/api/dictionaries/import/commit/route.ts`
- Test: `tests/unit/dictionary/dict-import.test.ts`

**Interfaces:**
- Consumes: `dictCreateSchema`（`@/lib/validators/dictionary`，使用 `dictCreateSchema.shape.code` / `.label` / `.sort`）、`exportToXlsx` / `attachmentHeader`（`@/server/services/export/excel`）、`requireDictManage`、`isDictEditable`、`DICT_CATEGORY_SPECS`、`audit`。
- Produces:
  - `ImportMode = "createOnly" | "upsertLabel"`；`ImportRowInput = { code: unknown; label: unknown; sort?: unknown }`；`ValidatedImportRow = { rowNumber: number; code: string; label: string; sort: number; action: "create" | "update"; beforeLabel?: string }`；`InvalidImportRow = { rowNumber: number; code: string; label: string; sort: number; error: string }`。
  - `parseDictImportBuffer(buf: Buffer): Promise<ImportRowInput[]>`（`exceljs` 解析 Sheet `"导入数据"` 或第 1 个 sheet；跳过全空行；超 2000 行抛 400）。
  - `validateImportRows(existingByCode: Map<string, string>, inputs: ImportRowInput[], mode: ImportMode): { valid: ValidatedImportRow[]; invalid: InvalidImportRow[] }`（纯函数，不访问 DB！便于单测全分支）。
  - `previewDictImport(user, params: { category: string; buffer: Buffer; mode: ImportMode }): Promise<{ summary: { total: number; createCount: number; updateCount: number; errorCount: number }; rows: Array<ValidatedImportRow & { error?: never } | (InvalidImportRow & { action: "error" })> }>`——**为前端简单起见返回行结构统一为 `{ rowNumber, code, label, sort, action: "create" | "update" | "error", beforeLabel?: string, error?: string }`**。
  - `commitDictImport(user, params: { category: string; mode: ImportMode; rows: ImportRowInput[] }): Promise<{ created: number; updated: number }>`（服务端重拉 DB 现有 code 调同一 `validateImportRows`，若有 invalid 整批 400 抛 `details` 携带 invalid 前 20 条，绝不部分写入；有 update 行时额外 `requireDictManage(user, ACTION.UPDATE)`）。
  - `buildDictExportBuffer(user, category): Promise<{ buffer: Buffer; fileName: string }>`（权限 `requireDictManage(user, ACTION.EXPORT)`）。
  - `buildDictTemplateBuffer(user, category): Promise<Buffer>`（权限 `requireDictManage(user, ACTION.CREATE)`）。

- [ ] **Step 1: 编写失败测试**

创建 `tests/unit/dictionary/dict-import.test.ts`（用 `exceljs` 现场构造 xlsx Buffer 测解析与校验纯函数）：

~~~ts
import { describe, it, expect, vi } from "vitest";
import ExcelJS from "exceljs";

vi.mock("@/server/db/prisma", () => ({ prisma: {} }));
vi.mock("@/server/audit", () => ({ audit: vi.fn(async () => ({})) }));

import { parseDictImportBuffer, validateImportRows } from "@/server/services/admin/dictionary-import";

async function buildXlsx(rows: Array<[string, string, number | null]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("导入数据");
  ws.addRow(["编码", "名称", "排序"]);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("字典 Excel 导入解析与预检纯函数", () => {
  it("解析 xlsx 跳过全空行", async () => {
    const buf = await buildXlsx([["A_1", "选项A", 1], ["", "", null], ["B.2", "选项B", 0]]);
    const rows = await parseDictImportBuffer(buf);
    expect(rows).toHaveLength(2);
  });

  it("code 允许点号但拒绝小写开头，label 必填", () => {
    const existing = new Map<string, string>([["EXIST_1", "旧名称"]]);
    const r = validateImportRows(existing, [
      { code: "B.2", label: "正常点号编码" },
      { code: "lower_bad", label: "小写编码" },
      { code: "EXIST_1", label: "试图撞已有编码" },
    ], "createOnly");
    expect(r.valid).toHaveLength(1);
    expect(r.invalid).toHaveLength(2);
    expect(r.invalid.find((x) => x.code === "EXIST_1")?.error).toContain("已存在");
  });

  it("文件内重复编码标错；upsertLabel 模式将已有编码转为 update 且记录 beforeLabel", () => {
    const existing = new Map<string, string>([["EXIST_1", "旧名称"]]);
    const r = validateImportRows(existing, [
      { code: "DUP", label: "第一次" },
      { code: "DUP", label: "第二次" },
      { code: "EXIST_1", label: "新名称" },
    ], "upsertLabel");
    expect(r.invalid.some((x) => x.code === "DUP")).toBe(true);
    expect(r.valid.find((x) => x.code === "EXIST_1")).toMatchObject({ action: "update", beforeLabel: "旧名称" });
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/dictionary/dict-import.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `dictionary-import.ts` 与 4 个路由**

1. 创建 `server/services/admin/dictionary-import.ts`：
   - 校验器：从 `dictCreateSchema.shape` 取 `code` / `label` 子 schema，`sort` 用 `z.number().int().min(0).max(9999).optional().default(0)`。
   - `parseDictImportBuffer(buf)`：`const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);` 取 `wb.getWorksheet("导入数据") ?? wb.worksheets[0]`（无 sheet 抛 400"文件为空"）；遍历 `ws.eachRow` 跳过第 1 行表头和全空行（`code` 与 `label` 均空且 `sort` 空则跳过；exceljs cell.value 若是富文本对象 `{ text }` 用 helper `cellText(v)` 提取字符串：`v == null ? "" : typeof v === "object" && "text" in v ? String((v as {text: unknown}).text) : String(v)`），push `{ code: cellText(c1), label: cellText(c2), sort: c3 === undefined || c3 === "" ? undefined : Number(c3) }`；结果 >2000 抛 400。
   - `validateImportRows`：遍历 `inputs`（下标 `i`，`rowNumber = i + 2` 对应 Excel 行号），用 zod `safeParse` code/label/sort 收集错误消息；维护 `seenCodes = new Set<string>()` 判文件内重复；再判 `existingByCode.has(code)` 时 `mode === "createOnly"` 报错、`upsertLabel` 生成 `action: "update", beforeLabel: existingByCode.get(code)`；合法新编码 `action: "create"`；有错的放入 `invalid`。
   - `previewDictImport`：`requireDictManage(user, ACTION.CREATE)`；`if (!isDictEditable(category)) throw 400/403`；`parseDictImportBuffer` 后查 `prisma.dictionary.findMany({ where: { category }, select: { code: true, label: true } })` 建 `existingByCode` Map，调 `validateImportRows` 合并 `valid`（带 `action`）与 `invalid`（映射为 `action: "error", error`）按 `rowNumber` 排序返回，计算 `summary`。
   - `commitDictImport`：先 `requireDictManage(user, ACTION.CREATE)`；同样重查 DB 构造 `existingByCode` 调 `validateImportRows`；若 `invalid.length > 0` 抛 `ApiError(ERROR_CODES.VALIDATION_FAILED, \`存在 \${invalid.length} 行错误数据，请修正后重新导入\`, 400, { invalid: invalid.slice(0, 20) })`；若 `valid.some(r => r.action === "update")` 则再 `await requireDictManage(user, ACTION.UPDATE)`；在 `prisma.$transaction` 内逐行 `create`（含 `category, code, label, sort, isActive: true`）或 `update`（`where: { category_code: { category, code } }`, `data` 仅 `{ label, ...(sort 显式非 undefined ? { sort } : {}) }`），然后写汇总审计 `action: "DICT_IMPORT", entity: "Dictionary", entityId: category, after: { category, mode, created, updated, changes: 前200条摘要 }`；返回 `{ created, updated }`。
   - `buildDictExportBuffer`：查该类目全部行（含停用，`orderBy: [{ sort: "asc" }, { code: "asc" }]`）与每行引用数（调用 `dictionary.ts` 导出的 helper 或在文件内简单 groupBy；把 `countUsagesByCode` 从 `dictionary.ts` 改为 `export` 直接复用），列：编码、名称、排序、状态（启用/停用）、业务引用数、更新时间；用 `exportToXlsx` 生成 `buffer` 返回 `{ buffer, fileName: \`数据字典_\${label}_\${YYYY-MM-DD}.xlsx\` }`。
   - `buildDictTemplateBuffer`：用 `ExcelJS.Workbook()` 建 Sheet `"导入数据"`（列 `编码`（width 24）、`名称`（width 30）、`排序`（width 10），只加表头行加粗）与 Sheet `"填写说明"`（行写：`编码规则：以大写字母开头，仅含大写字母/数字/下划线/点，最长 40 字符`、`名称：必填，最长 80 字`、`排序：0～9999 整数，可不填默认 0`、`单次最多 2000 行、文件不超过 2MB；仅支持 .xlsx`、`模式『仅新增』遇已存在编码报错；『新增并更新名称』对已有编码仅更新中文名称（不改启用状态）`、示例行展示放在说明页行 `示例编码 DEMO_A` / `示例名称 示例选项`）。

2. 4 个路由：
   - 下载类（`export`、`import-template`）：薄壳鉴权调 service 拿 buffer 后返回 `new Response(new Uint8Array(buffer), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": attachmentHeader(fileName) } })`（`export` 用 service 返回的 `fileName`，模板固定 `字典导入模板_${category}.xlsx`）。
   - `import/preview`：`POST` 包 `runWithRequestContext`：`const form = await req.formData()`；取 `file = form.get("file")`（校验 `file instanceof File`、`file.name.toLowerCase().endsWith(".xlsx")`、`file.size <= 2 * 1024 * 1024` 否则抛 400 `VALIDATION_FAILED`）、`category = String(form.get("category") ?? "")`、`mode = form.get("mode") === "upsertLabel" ? "upsertLabel" : "createOnly"`；`Buffer.from(await file.arrayBuffer())` 传 service 返回 `ok`。
   - `import/commit`：`POST` zod 校验 `{ category: z.string().min(1), mode: z.enum(["createOnly", "upsertLabel"]).default("createOnly"), rows: z.array(z.object({ code: z.unknown(), label: z.unknown(), sort: z.unknown().optional() })).min(1).max(2000) }`（zod 默认 strip 未知字段，前端即使传了 `action` 也会被剥掉）调 `commitDictImport` 返回 `ok`。

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/unit/dictionary/dict-import.test.ts tests/unit/dictionary/`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

~~~bash
git add server/services/admin/dictionary-import.ts app/api/dictionaries/export/route.ts app/api/dictionaries/import-template/route.ts app/api/dictionaries/import/preview/route.ts app/api/dictionaries/import/commit/route.ts tests/unit/dictionary/dict-import.test.ts server/services/admin/dictionary.ts
git commit -m "feat(dictionary): 实现字典 Excel 导入预检/事务导入/导出与模板下载"
~~~

---

### Task 6: 参数读写路由与共享参数表单组件（供业务参数/留存年限/AI 策略三处复用）

**Files:**
- Create: `app/api/system/config/route.ts`（`GET` + `PUT`）
- Create: `app/api/system/config/reset/route.ts`（`POST`）
- Create: `components/system/config-value-input.tsx`
- Create: `components/system/config-scope-panel.tsx`
- Test: `tests/unit/system/config-value.test.ts`（测试纯函数 `parseDaysListInput` 与 `isConfigDirty`）

**Interfaces:**
- Consumes: Batch 1 `listConfigsByScope`、`writeConfigOverrides`、`resetConfigOverrides`。
- Produces:
  - `GET /api/system/config?scope=system|ai|operationLog`（service 内已按 scope 卡 READ 权限）→ `ok(ConfigItemView[])`。
  - `PUT /api/system/config` body `{ values: Record<string, unknown> }` → `ok(await writeConfigOverrides(user, values))`（service 逐 key 校验 `writePermission`）。
  - `POST /api/system/config/reset` body `{ keys: string[] }` → `ok(await resetConfigOverrides(user, keys))`。
  - 纯函数（从 `lib/shared/config-form.ts` 导出便于 Node 单测，UI 组件再 re-export 使用）：
    - `parseDaysListInput(text: string): number[] | null`（按逗号/空格/中文逗号分隔解析 1～365 整数，去重降序；空串返回 `[]` 交由 zod 判 min(1)；任一非整数或越界返回 `null`）。
    - `isConfigDirty(current: unknown, draft: unknown): boolean`（`JSON.stringify` 规范化比较，undefined 与缺省视为同值）。
  - React 组件：
    - `ConfigValueInput({ spec, value, onChange }: { spec: ConfigSpec; value: unknown; onChange: (next: unknown) => void })`
    - `ConfigScopePanel({ scope, groupFilter }: { scope: ConfigScope; groupFilter?: string[] })`

- [ ] **Step 1: 编写纯函数失败测试**

创建 `lib/shared/config-form.ts` 前先写 `tests/unit/system/config-value.test.ts`：

~~~ts
import { describe, it, expect } from "vitest";
import { parseDaysListInput, isConfigDirty } from "@/lib/shared/config-form";

describe("参数表单值解析纯函数", () => {
  it("parseDaysListInput 解析并去重降序，非法值返回 null", () => {
    expect(parseDaysListInput("7,30,7,15")).toEqual([30, 15, 7]);
    expect(parseDaysListInput("30， 7")).toEqual([30, 7]);
    expect(parseDaysListInput("abc")).toBeNull();
    expect(parseDaysListInput("0")).toBeNull();
    expect(parseDaysListInput("366")).toBeNull();
  });
  it("isConfigDirty 对数组/对象做内容比较", () => {
    expect(isConfigDirty([30, 7], [30, 7])).toBe(false);
    expect(isConfigDirty([30, 7], [15, 3])).toBe(true);
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/config-value.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现纯函数、参数路由与两个共享 React 组件**

1. 创建 `lib/shared/config-form.ts`：

~~~ts
export function parseDaysListInput(text: string): number[] | null {
  const parts = text.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 365) return null;
    nums.push(n);
  }
  return [...new Set(nums)].sort((a, b) => b - a);
}

export function isConfigDirty(current: unknown, draft: unknown): boolean {
  return JSON.stringify(current ?? null) !== JSON.stringify(draft ?? null);
}
~~~

2. 创建 3 个参数路由端点（`app/api/system/config/route.ts` 含 `GET`/`PUT` 两个导出，`reset/route.ts` 含 `POST`）：
   - 均包 `runWithRequestContext(req, async () => { try { const user = await requireSession(); ... } catch (e) { return err(e); } })`。
   - `GET`：zod 校验 `scope = z.enum(["system", "ai", "operationLog"]).parse(sp.scope)` → `ok(await listConfigsByScope(user, scope))`。
   - `PUT`：zod `z.object({ values: z.record(z.string(), z.unknown()) }).refine(o => Object.keys(o.values).length > 0, "values 不能为空")` → `ok(await writeConfigOverrides(user, body.values))`。
   - `reset`：`POST` zod `z.object({ keys: z.array(z.string().min(1)).min(1).max(50) })` → `ok(await resetConfigOverrides(user, body.keys))`。

3. 创建 `components/system/config-value-input.tsx`（`"use client"`）：
   - `number`：`<InputNumber min={minFromSpec} style={{ width: 180 }} value={typeof value === "number" ? value : undefined} onChange={(v) => onChange(v ?? 0)} addonAfter={spec.unit} />`（从 `spec.schema` 取 min 不方便时直接用通用 min：输入合法性最终由服务端 `spec.schema` 把关，前端 InputNumber 仅设 `style={{ width: 180 }}` 与 `value`/`onChange`，避免解析 zod 内部结构——简洁稳健）。
   - `daysList`：组件 `DaysListField` 内部 `const [text, setText] = useState(toText(value))`，`useEffect` 在 `value` 变化（JSON 比较）时同步 `setText`；`<Input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { const n = parseDaysListInput(text); if (n && n.length > 0) { onChange(n); setText(n.join(", ")); } else if (text.trim() === "") { onChange([]); } }} placeholder="如 30, 7, 1" style={{ width: 220 }} addonAfter={spec.unit} />` 下方小字提示"逗号分隔 1～365 整数，最多 5 个档位"。
   - `boolean`：`<Switch checked={Boolean(value)} onChange={(v) => onChange(v)} />`。
   - `budgetMode`：`<Radio.Group value={String(value ?? "WARN")} onChange={(e) => onChange(e.target.value)}>` 两个 `<Radio.Button value="WARN">仅告警（推荐）</Radio.Button>` 和 `<Radio.Button value="BLOCK">硬拦截</Radio.Button>`。
   - `decimal`：`<Input value={String(value ?? "")} onChange={(e) => onChange(e.target.value.trim())} style={{ width: 200 }} addonAfter={spec.unit} />`。
   - `nullableDecimal`：`<Input allowClear value={value === null || value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value.trim() ? e.target.value.trim() : null)} placeholder="留空表示不限" style={{ width: 200 }} addonAfter={spec.unit} />`。
   - `modelPrices`：受控渲染 `rows = Object.entries((value ?? {}) as Record<string, { cacheHit: string; cacheMiss: string; completion: string }>)` 为紧凑 `Table`（`pagination={false}`、`size="small"`）：列 1 模型名 `<Input value={k} disabled={是否内置默认key} onChange={...重命名key} />`（内置 key 从 `Object.keys(spec.defaultValue as object)` 取，内置 key 禁改删，允许添加新模型 key）；列 2/3/4 为 `cacheHit` / `cacheMiss` / `completion` 的 `<Input size="small" value={...} onChange={...更新map} />`（宽度 110）；操作列删除非内置行按钮；表格下方 `<Button size="small" icon={<PlusOutlined />} onClick={新增空模型行（如 "deepseek-new" + 默认三价）}>添加模型单价</Button>`。每次编辑都调用 `onChange(nextRecord)`。

4. 创建 `components/system/config-scope-panel.tsx`（`"use client"`）：
   - 拉取 `GET /api/system/config?scope=${scope}` 存 `items: ConfigItemView[]` 与 `draft`（`Record<string, unknown>`），`useEffect` 在 `scope` 或 `items` 首次加载/刷新后把 `draft` 重置为各 `currentValue` 的副本；提供 `reload()`。
   - `groupFilter` 传入时只显示这些分组；按 `group` 保序分组渲染：每组标题 `<Typography.Title level={5}>` + 参数行列表（每行 flex 布局桌面横排手机换行：左侧 `label`（粗体）+ `description`（12px 灰字）固定最小宽度，右侧 `ConfigValueInput`（spec 由 `key` 从 `CONFIG_SPECS` 查，或后端 `ConfigItemView` 已返回所有必要展示字段+前端 `getConfigSpec(item.key)` 取 schema 传给 `ConfigValueInput`——直接用 `getConfigSpec(item.key)!`）+ 来源 Tag（`db`→蓝`数据库设置`、`env`→紫`env 变量`、`default`→灰`系统默认`）+ `updatedAt` 修改时间（若 `source==="db"`）+ `恢复默认` 链接按钮（仅 `source === "db"` 显示，Popconfirm 后调 reset 再 reload））。
   - 每组底部`保存本组修改`按钮：用 `isConfigDirty` 收集该组 dirty items；`disabled` 当 dirty 数为 0；点击调 `modal.confirm({ title: "确认保存参数修改", content: <div>...</div>, okText: "保存生效", onOk: async () => { ... PUT ... } })`；`content` 内列出每条 `label: 格式化旧值 → 格式化新值`，若 key 为 `message.purgeDeletedAfterDays` 或 `message.archiveAfterReadDays` 且新数值 `<` 旧数值额外显示 `<div style={{ color: "#d46b08" }}>注意：缩短保留天数后，下次定时任务将按新标准处理更多数据。</div>`；`onOk` 调 `PUT /api/system/config`（`values` 只包含 dirty keys 的新值），检查 `j.code === 0` 否则抛 Error 让 modal 保留/报错提示，成功后 `message.success("参数已保存并即时生效")` 并 `await reload()`。
   - 前端按钮写权限提示：面板传入 `readOnly?: boolean`（可选 prop，默认 false；由调用方按用户 `session.user.permissions` 决定是否传 readOnly 隐藏保存与恢复默认按钮——本组件加上 `readOnly?: boolean` prop 支持）。

- [ ] **Step 4: 运行单测与类型检查**

Run: `npx vitest run tests/unit/system/config-value.test.ts tests/unit/system/system-config.test.ts && npx tsc --noEmit`
Expected: PASS，`tsc` 通过。

- [ ] **Step 5: Commit**

~~~bash
git add lib/shared/config-form.ts app/api/system/config/route.ts app/api/system/config/reset/route.ts components/system/config-value-input.tsx components/system/config-scope-panel.tsx tests/unit/system/config-value.test.ts
git commit -m "feat(config): 新增参数读写接口与通用参数表单组件"
~~~

---

### Task 7: 字典前端完整重做与 `params` Tab 接线

**Files:**
- Create: `app/(app)/admin/dictionaries/_components/DictImportModal.tsx`
- Create: `app/(app)/admin/dictionaries/_components/DictManageTab.tsx`
- Modify: `app/(app)/admin/dictionaries/page.tsx`（重写为 Suspense 包裹的 Tabs 容器，接 `dict` 与 `params`）

**Interfaces:**
- Consumes: Task 2-6 所有字典 API 与 `ConfigScopePanel`、`useSession`（从 `next-auth/react` 取 `session.user.permissions`）。
- Produces: 完整可用页面 `/admin/dictionaries?tab=dict`（默认）与 `/admin/dictionaries?tab=params`。

- [ ] **Step 1: 实现 `DictImportModal.tsx`（完整组件）**

创建 `app/(app)/admin/dictionaries/_components/DictImportModal.tsx`（`"use client"`）：
- Props：`{ category: string; categoryLabel: string; open: boolean; onClose: () => void; onImported: () => void }`。
- 状态：`file: File | null`、`mode: "createOnly" | "upsertLabel"`（默认 `createOnly`）、`preview`（含 `summary: { total, createCount, updateCount, errorCount }` 和 `rows: Array<{ rowNumber, code, label, sort, action: "create" | "update" | "error", beforeLabel?: string, error?: string }>` 或 null）、`busy: boolean`。
- UI（`<Modal open={open} title={...} width={760} footer={...} onCancel={onClose}>`）：
  - 顶部工具行：`下载导入模板` 链接按钮（调 `downloadExcel(\`/api/dictionaries/import-template?category=\${category}\`, \`模板_\${category}.xlsx\`)`，import `downloadExcel` from `@/lib/client/excel-client`）+ `Radio.Group` 模式（`createOnly` "仅新增（编码已存在时报错）" / `upsertLabel` "新增并更新已有编码的名称"，切换 mode 时 `setPreview(null)`）。
  - `<Upload beforeUpload={(f) => { ...校验 .xlsx 后缀和 ≤2MB，通过则 setFile(f); setPreview(null); return false; }} maxCount={1} accept=".xlsx" onRemove={() => { setFile(null); setPreview(null); }}><Button icon={<UploadOutlined />}>选择 .xlsx 文件</Button></Upload>`。
  - 选文件后显示 `解析预览` 按钮：调 `POST /api/dictionaries/import/preview`（FormData append `file`、`category`、`mode`），成功后 `setPreview(j.data)`，失败 `message.error(j.message)`。
  - 预览渲染：统计 Tag（共 N / 新增绿 / 更新橙 / 错误红）+ `<Table size="small" rowKey="rowNumber" pagination={{ pageSize: 10 }} scroll={{ x: 600 }} dataSource={preview.rows} columns={...} />`（列：行号、编码、名称、排序、动作 Tag（create 蓝"新增"/update 金"更新"/error 红"错误"）、说明（`error` 红字或 `beforeLabel ? \`原名称：\${beforeLabel}\` : "—"`））。
  - Modal footer：`取消` 和 `确认导入`（`type="primary"`，`disabled={!preview || preview.summary.errorCount > 0 || (preview.summary.createCount + preview.summary.updateCount) === 0}`，`loading={busy}`，点击调 `POST /api/dictionaries/import/commit` JSON body `{ category, mode, rows: preview.rows.filter(r => r.action !== "error").map(r => ({ code: r.code, label: r.label, sort: r.sort })) }`；成功 `message.success(\`导入完成：新增 \${j.data.created} 条，更新 \${j.data.updated} 条\`)` 并调 `onImported()` 与 `onClose()`，失败 `message.error(j.message)`）。

- [ ] **Step 2: 实现 `DictManageTab.tsx`（完整组件）**

创建 `app/(app)/admin/dictionaries/_components/DictManageTab.tsx`（`"use client"`）：
- 类型：`type DictManageRow = DictRow & { usageCount?: number | null; updatedAt?: string }`（`import type { DictRow } from "./DictTableView"`）；`CategorySummary` 类型（`category, label, group, readonly, deprecated, total, activeCount`）。
- 权限：`useSession()` 取 `perms = session?.user.permissions ?? []`，helper `can(action: string)` 判断 `SYSTEM_CONFIG` 是否含对应 action（显隐新建/编辑/批量/导入按钮）。
- 状态：`summaries: CategorySummary[]`（拉 `GET /api/dictionaries?view=summary`）、`selected`（默认 `"CUSTOMER_INDUSTRY"`）、`rows`、`total`、`loading`、`keyword`、`includeInactive`（默认 true）、`page/pageSize`（默认 1/50）、`selectedRowKeys`、`editTarget` + `editOpen`（用现有 `DictEditDrawer`）、`createOpen`（用现有 `CreateDictDrawer` 传 `defaultCategory={selected}`）、`importOpen`（用 `DictImportModal`）、`changeLogOpen`、`usagesRow`（引用明细 Drawer）、`sortMode`（排序调整开关）。
- 数据加载：
  - `loadSummary()` 拉 `view=summary` 更新左侧计数。
  - `loadRows()`：若 `getDictSpec(selected)?.shape === "tree"`（REGION），拉 `/api/dictionaries?category=REGION&tree=true` 递归拍平为 `DictManageRow[]`（含 `parentCode` 列展示，用前端分页 `dataSource` 全量给 `Table` 客户端分页，一次几千行 `pagination={{ pageSize: 100 }}` 即可）；普通类目拉 `GET /api/dictionaries?category=...&includeInactive=...&keyword=...&page=...&pageSize=...` 用服务端分页 `{ current: page, pageSize, total }`。
- 布局：桌面左 230px 右自适应（`display: flex, gap: 16`，`useResponsive().isMobile` 时改为上下堆叠并用 `Select` 选择类目替代左侧 `Menu`）：左侧 antd `Menu` `mode="inline"` `selectedKeys={[selected]}` `items` 分 3 组（`type: "group"` label 分别为 `可维护字典` / `系统内置枚举` / `历史归档`），每项 label 为 `名称 (total)`，`onClick` 切 `selected`、重置 `page=1` 和选中行。
- 右侧内容：标题 + 说明 `Alert`（只读/归档显示 `readonlyReason`），工具栏 `Space wrap`：关键词 `Input.Search`、显示已停用 `Switch`、`刷新`；可维护且有权限加 `新建`、`导入`、`调整排序`（`Switch` 切 `sortMode`）、`变更记录`；有 `EXPORT` 权限显示 `导出`（`downloadExcel`）；选中行非空且可维护显示 `批量启用`/`批量停用`（调 `POST /api/dictionaries/batch-status`）。
- 表格列：名称、编码（等宽）、父编码（仅 REGION）、状态 Tag、`业务引用`（可维护类目渲染 `<Button type="link" size="small" onClick={() => setUsagesRow(r)}>{r.usageCount ?? 0}</Button>`，只读显示 `—`）、排序、更新时间、操作（`编辑`；`停用`/`启用`——**停用保护**：`next=false && (r.usageCount ?? 0) > 0` 时用 `modal.confirm` 展示"当前有 N 条有效业务记录正在使用...停用后历史仍显示中文名..."确认后执行；否则直接确认执行 `PATCH /api/dictionaries/${r.id}` `{ isActive: next }`）。
- `sortMode` 开启时操作列显示 `上移`/`下移` 按钮：交换当前页 `rows` 相邻两项后，按当前页原有 `sort` 升序序列重新赋给新顺序（`sortedSorts = rows.map(r => r.sort).sort((a,b)=>a-b)`，第 i 项取 `sortedSorts[i]`），提交 `POST /api/dictionaries/reorder` `{ items }` 后 `afterMutate()`。
- `afterMutate()` 统一执行 `await refreshDict(selected)`（内部已失效 labelMap）+ `await Promise.all([loadRows(), loadSummary()])`。
- 两个内嵌 Drawer（可写在同一文件底部小组件）：
  - 变更记录 Drawer：调 `GET /api/operation-logs?entity=Dictionary&dictCategory=${category}&pageSize=50`，`Table` 列时间/动作/操作人，点行设 `logId` 打开现有 `<OperationLogDrawer logId={logId} onClose={() => setLogId(null)} />`。
  - 引用明细 Drawer：`usagesRow` 非空打开，按 `page` 调 `GET /api/dictionaries/${usagesRow.id}/usages?page=...&pageSize=20` 展示 `title`、`subtitle` 和 `<Link href={item.href}>打开记录</Link>`。

- [ ] **Step 3: 重写 `app/(app)/admin/dictionaries/page.tsx` 容器**

~~~tsx
"use client";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Tabs } from "antd";
import { useSession } from "next-auth/react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DictManageTab } from "./_components/DictManageTab";
import { ConfigScopePanel } from "@/components/system/config-scope-panel";

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { data: session } = useSession();
  const perms = session?.user.permissions ?? [];
  const canRead = perms.some((p) => p.resource === "SYSTEM_CONFIG" && p.actions.includes("READ"));
  const canWriteConfig = perms.some((p) => p.resource === "SYSTEM_CONFIG" && p.actions.includes("UPDATE"));
  const tab = sp.get("tab") === "params" ? "params" : "dict";
  if (session && !canRead) {
    return <Page><PageHeader title="字典与参数" /><div style={{ color: "#cf1322" }}>无权限：当前账号没有访问字典与参数的权限，请联系管理员授权</div></Page>;
  }
  return (
    <Page>
      <PageHeader title="字典与参数" subtitle="维护业务可选字典项与查看系统枚举，在线调整提醒与留存参数" />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/dictionaries?tab=${k}`)}
        items={[
          { key: "dict", label: "数据字典", children: <DictManageTab /> },
          { key: "params", label: "业务参数", children: <ConfigScopePanel scope="system" readOnly={!canWriteConfig} /> },
        ]}
      />
    </Page>
  );
}

export default function DictionariesPage() {
  return <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}><Inner /></Suspense>;
}
~~~

- [ ] **Step 4: 运行类型检查与 lint（仅本次修改文件）**

Run: `npx tsc --noEmit && npx eslint "app/(app)/admin/dictionaries"`
Expected: 全部通过（`DictEditDrawer` 的 `onSaved` 参数类型为 `(category: string) => void`，传 `() => { void afterMutate(); }` 兼容）。

- [ ] **Step 5: Commit**

~~~bash
git add app/\(app\)/admin/dictionaries/page.tsx app/\(app\)/admin/dictionaries/_components/DictImportModal.tsx app/\(app\)/admin/dictionaries/_components/DictManageTab.tsx
git commit -m "feat(dictionary): 字典管理前端三组分类、引用明细、导入与批量操作落地"
~~~

---

### Task 8: 全部 `scope=system` 参数接入真实代码消费点（免重启生效）

**Files:**
- Modify: `server/jobs/runner.ts`（`contractExpiringJob` 与 `invoiceOverdueJob`）
- Modify: `server/jobs/certificate-expiry-check.ts`
- Modify: `server/services/contract/linkage-checks.ts`（增加可选 `daysOverride` 参数保持纯函数）
- Modify: `server/jobs/daily-linkage-check.ts` 与 `server/services/contract/overview.ts`（调用方传 `getConfig` 值）
- Modify: `server/jobs/notification-cooldown.ts` 与 `server/jobs/contract-renewal-remind.ts`（冷却天数与回溯窗口）
- Modify: `server/jobs/message-archive.ts` 与 `server/jobs/message-recycle-purge.ts`（去掉模块加载期冻结常量）
- Modify: `server/auth/login-rate-limit.ts`（锁定时长与阈值读参数）
- Test: `tests/unit/system/system-params-consumers.test.ts`

**Interfaces:**
- Consumes: `ensureConfigFresh` 与 `getConfig`（Batch 1 `config.ts`）。
- Produces:
  - `isNoInvoiceOverdue(contract, hasIssuedInvoice, now, daysOverride?: number)` 与 `isInvoicePaymentGap(input, now, daysOverride?: number)`：不传第 4/3 参时行为与原来 30 天完全一致（旧单测 100% 兼容）。
  - `shouldSendWithCooldown(last, fingerprint, now, cooldownMs?: number)`：不传第 4 参时读 `getConfig("reminder.cooldownDays")` 天（默认 14 天，旧单测行为一致）。
  - 所有 job 执行入口先 `await ensureConfigFresh()` 再读 `getConfig`。

- [ ] **Step 1: 编写参数接入测试**

创建 `tests/unit/system/system-params-consumers.test.ts`（测纯函数 override 与冷却参数即时生效）：

~~~ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const cfg = vi.hoisted(() => ({ map: new Map<string, unknown>([["reminder.cooldownDays", 14]]) }));
vi.mock("@/server/services/system/config", () => ({
  getConfig: vi.fn((k: string) => cfg.map.get(k)),
  ensureConfigFresh: vi.fn(async () => {}),
}));

import { isNoInvoiceOverdue, isInvoicePaymentGap } from "@/server/services/contract/linkage-checks";
import { shouldSendWithCooldown } from "@/server/jobs/notification-cooldown";

describe("参数消费点纯逻辑读取配置", () => {
  beforeEach(() => cfg.map.set("reminder.cooldownDays", 14));

  it("未开票判定支持 daysOverride 参数且缺省仍为 30 天", () => {
    const now = new Date("2026-12-29T00:00:00+08:00");
    const start = new Date("2026-12-10T00:00:00+08:00"); // 19 天前
    expect(isNoInvoiceOverdue({ status: "ACTIVE", startDate: start }, false, now)).toBe(false);
    expect(isNoInvoiceOverdue({ status: "ACTIVE", startDate: start }, false, now, 10)).toBe(true);
  });

  it("回款缺口天数支持 override", () => {
    const now = new Date("2026-12-29T00:00:00+08:00");
    const invDate = new Date("2026-12-10T00:00:00+08:00");
    const input = { status: "ACTIVE", invoicedAmount: 20000, paidAmount: 0, latestInvoiceDate: invDate };
    expect(isInvoicePaymentGap(input, now)).toBe(false);
    expect(isInvoicePaymentGap(input, now, 10)).toBe(true);
  });

  it("冷却天数从配置实时读取（改为 3 天后 5 天前的消息不拦截）", () => {
    const now = new Date("2026-12-29T00:00:00Z");
    const last = { sentAt: new Date("2026-12-24T00:00:00Z"), fingerprint: "NO_INVOICE_BASE" };
    expect(shouldSendWithCooldown(last, "NO_INVOICE_BASE", now)).toBe(false); // 默认 14 天冷却中
    cfg.map.set("reminder.cooldownDays", 3);
    expect(shouldSendWithCooldown(last, "NO_INVOICE_BASE", now)).toBe(true); // 改成 3 天立即可发
  });
});
~~~

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/unit/system/system-params-consumers.test.ts`
Expected: FAIL（override 参数尚未实现，冷却读的是常量 14 天）。

- [ ] **Step 3: 逐文件精确修改消费点**

1. `server/services/contract/linkage-checks.ts`：
   - `isNoInvoiceOverdue` 签名第 4 参加 `daysOverride?: number`，函数最后一行改为 `return contract.startDate.getTime() <= now.getTime() - (daysOverride ?? NO_INVOICE_DAYS) * DAY_MS;`。
   - `isInvoicePaymentGap` 签名改为 `export function isInvoicePaymentGap(input: GapCheckInput, now: Date, daysOverride?: number): boolean {`，最后一行改为 `return input.latestInvoiceDate.getTime() <= now.getTime() - (daysOverride ?? GAP_MIN_INVOICE_AGE_DAYS) * DAY_MS;`。

2. `server/jobs/notification-cooldown.ts`：
   - 顶部加 `import { getConfig } from "@/server/services/system/config";`。
   - `shouldSendWithCooldown(last, fingerprint, now, cooldownMs?: number)` 第 4 参加 `cooldownMs?: number`，判断行改为：
     `const windowMs = cooldownMs ?? (getConfig<number>("reminder.cooldownDays") * 24 * 60 * 60 * 1000); if (now.getTime() - last.sentAt.getTime() >= windowMs) return true;`（保留其余 fingerprint 比较行不变）。

3. `server/jobs/runner.ts`（`contractExpiringJob` 与 `invoiceOverdueJob`）：
   - 顶部 import `ensureConfigFresh, getConfig` from `@/server/services/system/config`。
   - `contractExpiringJob` 第一行加 `await ensureConfigFresh();`，`const targets = [30, 7, 1];` 改为 `const targets = getConfig<number[]>("contract.expireRemindDays");`（`targets` 在 `for (const days of targets)` 使用，数组元素类型为 number，原逻辑不变）。
   - `invoiceOverdueJob` 第一行加 `await ensureConfigFresh();`，`cutoff.setDate(cutoff.getDate() - 30);` 改为 `cutoff.setDate(cutoff.getDate() - getConfig<number>("invoice.overdueRemindDays"));`。

4. `server/jobs/certificate-expiry-check.ts`：
   - 顶部 import `ensureConfigFresh, getConfig`。
   - 原 `const THRESHOLDS = [30, 15, 7] as const;` 改名 `DEFAULT_THRESHOLDS`（或直接保留并加新局部变量覆盖：`const thresholds: number[] = getConfig<number[]>("certificate.expireRemindDays")`）。
   - 在 `runCertificateExpiryCheck` 函数体开头加：
     ```ts
     await ensureConfigFresh();
     const thresholds: number[] = getConfig<number[]>("certificate.expireRemindDays");
     const maxWindow = Math.max(...thresholds);
     const horizon = new Date(now.getTime() + maxWindow * 24 * 60 * 60 * 1000);
     ```
     （替换原 `const horizon = ... 30 ...` 行）；下方循环内 `THRESHOLDS.filter((t) => daysLeft <= t)` 改为 `thresholds.filter((t) => daysLeft <= t)`。

5. `server/jobs/daily-linkage-check.ts`：
   - 顶部 import `ensureConfigFresh, getConfig`。
   - `runDailyLinkageCheck` 开头加 `await ensureConfigFresh(); const noInvoiceDays = getConfig<number>("linkage.noInvoiceDays"); const gapDays = getConfig<number>("linkage.invoicePaymentGapDays"); const cooldownMs = getConfig<number>("reminder.cooldownDays") * DAY_MS;`。
   - `const noInvoiceCutoff = new Date(now.getTime() - NO_INVOICE_DAYS * DAY_MS);` 改为 `const noInvoiceCutoff = new Date(now.getTime() - noInvoiceDays * DAY_MS);`。
   - 约第 64 行 `createdAt: { gte: new Date(now.getTime() - REMINDER_LOOKBACK_MS) }` 改为 `createdAt: { gte: new Date(now.getTime() - Math.max(REMINDER_LOOKBACK_MS, cooldownMs + DAY_MS)) }`（防冷却配置大于 30 天时回溯窗口截断）。
   - 第 86 行 `isNoInvoiceOverdue(c, hasIssuedInvoice, now)` 传第 4 参 `noInvoiceDays`。
   - 第 111 行 `isInvoicePaymentGap({ ... }, now)` 传第 3 参 `gapDays`。
   - 循环内所有 `shouldSendWithCooldown(...)` 调用第 4 参传 `cooldownMs`（grep 本文件 `shouldSendWithCooldown(` 全部补第 4 参）。

6. `server/services/contract/overview.ts`（`warnings` 计算处约 137 行）：
   - 顶部 import `ensureConfigFresh, getConfig`。
   - `const warnings = {` 之前加 `await ensureConfigFresh(); const noInvoiceDays = getConfig<number>("linkage.noInvoiceDays"); const gapDays = getConfig<number>("linkage.invoicePaymentGapDays"); const warnNow = new Date();`，`warnings` 两个调用改为 `isNoInvoiceOverdue({ status: c.status, startDate: c.startDate }, issuedInvoices.length > 0, warnNow, noInvoiceDays)` 和 `isInvoicePaymentGap({ ...原参数不变 }, warnNow, gapDays)`。

7. `server/jobs/contract-renewal-remind.ts`：
   - 顶部 import `ensureConfigFresh, getConfig`；`runContractRenewalRemind` 函数体开头加 `await ensureConfigFresh(); const cooldownMs = getConfig<number>("reminder.cooldownDays") * DAY_MS;`（文件顶部已有 `const DAY_MS = 86_400_000;` 直接复用）。
   - 第 48 行 `REMINDER_LOOKBACK_MS` 改为 `Math.max(REMINDER_LOOKBACK_MS, cooldownMs + DAY_MS)`；grep 本文件 `shouldSendWithCooldown(` 的调用处第 4 参补 `cooldownMs`。

8. `server/jobs/message-archive.ts` 与 `server/jobs/message-recycle-purge.ts`：
   - 保留原 `DEFAULT_AFTER_DAYS` 常量声明兼容导出，顶部 import `ensureConfigFresh, getConfig`。
   - 在 `runMessageArchive`（约 32 行）与 `runMessageRecyclePurge`（约 31 行）函数体内 `const afterDays = DEFAULT_AFTER_DAYS;` 替换为：
     `await ensureConfigFresh(); const afterDays = getConfig<number>("message.archiveAfterReadDays");`（recycle 文件换成 `"message.purgeDeletedAfterDays"`）。
   - 运行 `tests/unit/jobs/message-recycle-purge.test.ts` 等消息测试确认兼容（若有单测设置 `process.env.MESSAGE_RECYCLE_PURGE_DAYS` 期望生效——`getConfig` 三级回退在 DB 无覆盖时会读 `process.env`！所以 env 单测也会继续通过！这是 `getConfig` 回退 env 设计的直接红利）。

9. `server/auth/login-rate-limit.ts`：
   - 顶部 import `ensureConfigFresh, getConfig`。
   - 保留 `LOGIN_POLICY` 导出（IP 限速与衰减仍用它的 `IP_*` 和 `FAIL_DECAY_MS` 字段不动）。
   - `recordUserFail` 函数体开头加 `await ensureConfigFresh(); const maxFails = getConfig<number>("security.userMaxFails"); const lockMs = getConfig<number>("security.userLockMinutes") * 60_000;`。
   - 原 102-105 行 `if (nextCount >= LOGIN_POLICY.USER_FAILS_BEFORE_LOCK + 1) { ... } else if ...` 替换为：
     ```ts
     if (nextCount >= maxFails + 1) {
       lockedUntil = new Date(now.getTime() + Math.max(60 * 60_000, lockMs * 4));
     } else if (nextCount >= maxFails) {
       lockedUntil = new Date(now.getTime() + lockMs);
     }
     ```

- [ ] **Step 4: 运行单测与相关 job/登录安全回归测试**

Run: `npx vitest run tests/unit/system/system-params-consumers.test.ts tests/unit/jobs tests/api/linkage-check.test.ts tests/unit/server -t "" 2>/dev/null || npx vitest run tests/unit/system/system-params-consumers.test.ts tests/unit/jobs tests/api/linkage-check.test.ts`
再跑涉及登录锁定的测试：`rg -l "recordUserFail" tests` 找出相关测试文件并用 `npx vitest run <文件列表>` 一起跑（如有测试调 `recordUserFail` 且 mock 了 prisma.user，确认 `config.ts` 的 `ensureConfigFresh` 因 mock `systemConfig.findMany` 不存在而报错——**重要防坑**：在 mock 了 prisma 的登录测试里 `ensureConfigFresh` 会调 `prisma.systemConfig.findMany()`！若该测试 prisma mock 没写 `systemConfig`，`ensureConfigFresh` 会抛 TypeError 导致登录测试挂掉！**在 `config.ts` 的 `loadOverridesIntoCache` 外层加容错**：读取失败时仅 `console.warn` 并保留现有缓存/空覆盖（`cache = cache ?? { loadedAt: Date.now(), overrides: new Map() }`），这样即使单测未 mock `systemConfig` 也安全回退到 env/默认，生产 DB 短暂抖动也不影响登录主流程！在 `config.ts` 中实施此容错并补一条单测）。

- [ ] **Step 5: Commit**

~~~bash
git add server/jobs/runner.ts server/jobs/certificate-expiry-check.ts server/services/contract/linkage-checks.ts server/jobs/daily-linkage-check.ts server/services/contract/overview.ts server/jobs/notification-cooldown.ts server/jobs/contract-renewal-remind.ts server/jobs/message-archive.ts server/jobs/message-recycle-purge.ts server/auth/login-rate-limit.ts server/services/system/config.ts tests/unit/system/system-params-consumers.test.ts
git commit -m "feat(config): 全部提醒留存安全参数接入真实代码消费点免重启生效"
~~~

---

### Task 9: Batch 3 收口全量验证

**Files:**
- Modify: 本批次引起断言变化的既有测试（仅按新契约更新断言）

- [ ] **Step 1: 跑全量 typecheck 与 lint**

Run: `npm run typecheck && npm run lint`
Expected: `tsc` 0 error、eslint 无本次引入的 error。重点检查动态 `groupBy` 在字典引用计数中 TS 类型收窄合法，以及 React `useEffect` 依赖未触发 `react-hooks/exhaustive-deps` error（若有，用 ref 或补全依赖数组规范解决，不乱加 eslint-disable 除非周边同模式已有）。

- [ ] **Step 2: 跑全量 Vitest 并修复**

Run: `npm test`
Expected: 全量通过。确认字典导入导出、引用计数、权限兼容、labelMap、参数读写与参数消费测试全绿；旧统计测试若断言停用服务类型 label 显示 code，更新为"停用后仍显示字典中文名"的新预期。

- [ ] **Step 3: Commit 收尾**

~~~bash
git add tests lib server "app/(app)" components
git commit -m "test(dictionary): Batch 3 字典与参数改造回归适配" || true
~~~
