import { describe, it, expect } from "vitest";
import type { PreviewImportRow } from "@/server/services/admin/dictionary-import";
import {
  buildCategoryMenuGroups,
  buildDictListUrl,
  buildImportCommitRows,
  canDictAction,
  canViewOperationLog,
  flattenRegionTree,
  hasResourceAction,
  planMoveRow,
  REGION_TREE_URL,
  resolveSelectedCategory,
  validateImportFile,
  type CategorySummary,
  type DictManageRow,
} from "@/app/(app)/admin/dictionaries/_components/dict-manage-helpers";

function makeSummary(overrides: Partial<CategorySummary> & { category: string }): CategorySummary {
  return {
    label: overrides.category,
    group: "editable",
    readonly: false,
    deprecated: false,
    total: 0,
    activeCount: 0,
    ...overrides,
  };
}

describe("flattenRegionTree：REGION DictTreeNode[] 拍平", () => {
  it("按前序遍历递归拍平三级树并映射完整 DictManageRow 字段", () => {
    const nodes = [
      {
        id: "p1",
        code: "R11",
        label: "浙江省",
        parentCode: null,
        isActive: true,
        children: [
          {
            id: "c1",
            code: "R11.01",
            label: "杭州市",
            parentCode: "R11",
            isActive: true,
            children: [
              {
                id: "g1",
                code: "R11.01.01",
                label: "西湖区",
                parentCode: "R11.01",
                isActive: true,
                children: [],
              },
            ],
          },
          {
            id: "c2",
            code: "R11.02",
            label: "宁波市",
            parentCode: "R11",
            isActive: false,
            children: [],
          },
        ],
      },
      {
        id: "p2",
        code: "R12",
        label: "江苏省",
        parentCode: null,
        isActive: true,
      },
    ];

    const flat = flattenRegionTree(nodes);
    expect(flat.map((r) => r.code)).toEqual(["R11", "R11.01", "R11.01.01", "R11.02", "R12"]);
    expect(flat[0]).toEqual({
      id: "p1",
      category: "REGION",
      code: "R11",
      label: "浙江省",
      sort: 0,
      isActive: true,
      parentCode: null,
      createdAt: "",
      usageCount: null,
    });
    expect(flat[2]).toMatchObject({ code: "R11.01.01", parentCode: "R11.01", category: "REGION" });
    expect(flat[3]).toMatchObject({ code: "R11.02", isActive: false, usageCount: null, createdAt: "" });
  });

  it("空/undefined 输入返回空数组", () => {
    expect(flattenRegionTree(undefined)).toEqual([]);
    expect(flattenRegionTree(null)).toEqual([]);
    expect(flattenRegionTree([])).toEqual([]);
  });
});

describe("planMoveRow：当前页相邻交换与 sort 重排（含重复 sort 破平）", () => {
  type ServerRow = { id: string; code: string; sort: number };

  /** 模拟服务端落库后按 listAll 的 orderBy [{ sort: "asc" }, { code: "asc" }] 重新查询 */
  function simulateServerOrder(
    dbRows: readonly ServerRow[],
    items: Array<{ id: string; sort: number }>,
  ): ServerRow[] {
    const sortMap = new Map(items.map((it) => [it.id, it.sort]));
    return dbRows
      .map((r) => ({ ...r, sort: sortMap.get(r.id) ?? r.sort }))
      .sort((a, b) => a.sort - b.sort || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  }

  function targetAfterMove(rows: readonly ServerRow[], index: number, direction: "up" | "down"): string[] {
    const ids = rows.map((r) => r.id);
    const target = direction === "up" ? index - 1 : index + 1;
    const next = [...ids];
    const tmp = next[index]!;
    next[index] = next[target]!;
    next[target] = tmp;
    return next;
  }

  it("① 全部默认 sort=0：上移/下移后模拟服务端 (sort asc, code asc) 排序严格等于目标交换顺序（含连续多次移动）", () => {
    let current: ServerRow[] = [
      { id: "r1", code: "A", sort: 0 },
      { id: "r2", code: "B", sort: 0 },
      { id: "r3", code: "C", sort: 0 },
      { id: "r4", code: "D", sort: 0 },
    ];

    const moves: Array<[number, "up" | "down"]> = [
      [0, "down"], // [r2, r1, r3, r4] —— 若 sort 全仍为 0，code asc 会退回 [r1, r2, ...]
      [3, "up"],
      [1, "down"],
      [2, "up"],
    ];
    for (const [index, direction] of moves) {
      const expectedIds = targetAfterMove(current, index, direction);
      const plan = planMoveRow(current, index, direction);
      expect(plan).not.toBeNull();
      current = simulateServerOrder(current, plan!.items);
      expect(current.map((r) => r.id)).toEqual(expectedIds);
    }

    // 末尾上移一次单独验证
    const lastUp = planMoveRow(
      [
        { id: "a", code: "A", sort: 0 },
        { id: "b", code: "B", sort: 0 },
        { id: "c", code: "C", sort: 0 },
      ],
      2,
      "up",
    );
    const reordered = simulateServerOrder(
      [
        { id: "a", code: "A", sort: 0 },
        { id: "b", code: "B", sort: 0 },
        { id: "c", code: "C", sort: 0 },
      ],
      lastUp!.items,
    );
    expect(reordered.map((r) => r.id)).toEqual(["a", "c", "b"]);
  });

  it("② sort 全部互异时保留原 sort 多重集（不可变、不改入参），且服务端排序等于目标顺序", () => {
    const rows: DictManageRow[] = [
      { id: "a", category: "CUSTOMER_INDUSTRY", code: "A", label: "甲", sort: 30, isActive: true, parentCode: null, createdAt: "c1", usageCount: 3, updatedAt: "u1" },
      { id: "b", category: "CUSTOMER_INDUSTRY", code: "B", label: "乙", sort: 10, isActive: true, parentCode: null, createdAt: "c2", usageCount: 0, updatedAt: "u2" },
      { id: "c", category: "CUSTOMER_INDUSTRY", code: "C", label: "丙", sort: 20, isActive: true, parentCode: null, createdAt: "c3", usageCount: 1, updatedAt: "u3" },
    ];
    for (const r of rows) Object.freeze(r);
    Object.freeze(rows);

    const plan = planMoveRow(rows, 0, "down");
    expect(plan).toEqual({
      items: [
        { id: "b", sort: 10 },
        { id: "a", sort: 20 },
        { id: "c", sort: 30 },
      ],
    });
    expect(plan!.items.map((i) => i.sort).sort((x, y) => x - y)).toEqual([10, 20, 30]);
    expect(rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(rows.map((r) => r.sort)).toEqual([30, 10, 20]);

    const serverSorted = simulateServerOrder(rows, plan!.items);
    expect(serverSorted.map((r) => r.id)).toEqual(["b", "a", "c"]);
  });

  it("③ 非相邻重复 sort（如 [10, 10, 5]）移动后按服务端 sort 排序严格等于目标顺序", () => {
    const base: ServerRow[] = [
      { id: "x1", code: "X10", sort: 10 },
      { id: "x2", code: "X20", sort: 10 },
      { id: "x3", code: "X05", sort: 5 },
    ];

    for (const [index, direction] of [[2, "up"], [0, "down"], [1, "up"]] as Array<[number, "up" | "down"]>) {
      const expectedIds = targetAfterMove(base, index, direction);
      const plan = planMoveRow(base, index, direction);
      expect(plan).not.toBeNull();
      const sorts = plan!.items.map((i) => i.sort);
      expect(new Set(sorts).size).toBe(sorts.length);
      expect(simulateServerOrder(base, plan!.items).map((r) => r.id)).toEqual(expectedIds);
    }
  });

  it("④ 首项上移 / 末项下移 / 越界返回 null", () => {
    const rows = [
      { id: "a", code: "A", sort: 0 },
      { id: "b", code: "B", sort: 0 },
    ];
    expect(planMoveRow(rows, 0, "up")).toBeNull();
    expect(planMoveRow(rows, rows.length - 1, "down")).toBeNull();
    expect(planMoveRow(rows, -1, "up")).toBeNull();
    expect(planMoveRow(rows, rows.length, "down")).toBeNull();
    expect(planMoveRow([], 0, "up")).toBeNull();
    const single = [{ id: "s", code: "S", sort: 0 }];
    expect(planMoveRow(single, 0, "up")).toBeNull();
    expect(planMoveRow(single, 0, "down")).toBeNull();
  });

  it("⑤ 边界 sort 值始终为 0..9999 整数，超过 9999 回退为 i 序列", () => {
    // start=9989，2 行最大值恰好 9999，不超上限故保留步长 10
    const exactMax = planMoveRow(
      [
        { id: "a", code: "A", sort: 9989 },
        { id: "b", code: "B", sort: 9989 },
      ],
      0,
      "down",
    );
    expect(exactMax).toEqual({
      items: [
        { id: "b", sort: 9989 },
        { id: "a", sort: 9999 },
      ],
    });

    // start=9990，maxSort=10000 > 9999，回退为 i（0,1）
    const overflow = planMoveRow(
      [
        { id: "a", code: "A", sort: 9990 },
        { id: "b", code: "B", sort: 9990 },
        { id: "c", code: "C", sort: 9995 },
      ],
      1,
      "up",
    );
    expect(overflow).toEqual({
      items: [
        { id: "b", sort: 0 },
        { id: "a", sort: 1 },
        { id: "c", sort: 2 },
      ],
    });

    // 整页 200 行全 sort=0 时重编号仍全部为 <= 9999 的互异整数且顺序严格匹配
    const large = Array.from({ length: 200 }, (_, i) => ({
      id: `id-${i}`,
      code: `C${String(i).padStart(4, "0")}`,
      sort: 0,
    }));
    const plan = planMoveRow(large, 0, "down");
    expect(plan).not.toBeNull();
    for (const it of plan!.items) {
      expect(Number.isInteger(it.sort)).toBe(true);
      expect(it.sort).toBeGreaterThanOrEqual(0);
      expect(it.sort).toBeLessThanOrEqual(9999);
    }
    expect(simulateServerOrder(large, plan!.items).map((r) => r.id)).toEqual(
      targetAfterMove(large, 0, "down"),
    );
  });
});

describe("buildImportCommitRows：导入提交映射", () => {
  it("过滤 error 行；update 未填 sort 时绝不携带 sort 键，sort=0 必须保留", () => {
    const rows: PreviewImportRow[] = [
      { rowNumber: 2, code: "A", label: "甲", sort: 3, action: "create" },
      { rowNumber: 3, code: "B", label: "乙（新名）", action: "update", beforeLabel: "乙" },
      { rowNumber: 4, code: "C", label: "丙", sort: 0, action: "update" },
      { rowNumber: 5, code: "BAD", label: "坏行", sort: 1, action: "error", error: "编码已存在" },
    ];

    const out = buildImportCommitRows(rows);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual({ code: "A", label: "甲", sort: 3 });
    expect(out[1]).toEqual({ code: "B", label: "乙（新名）" });
    expect("sort" in out[1]!).toBe(false);
    expect(Object.keys(out[1]!)).toEqual(["code", "label"]);
    expect(out[2]).toEqual({ code: "C", label: "丙", sort: 0 });
    expect(out.some((r) => r.code === "BAD")).toBe(false);
  });
});

describe("权限显隐 helper 与 requireDictManage 对齐", () => {
  it("非 EXPORT 操作支持 SYSTEM_CONFIG 或 DICTIONARY 双通道", () => {
    const sysOnly = [{ resource: "SYSTEM_CONFIG", actions: ["READ", "CREATE", "UPDATE"] }];
    expect(canDictAction(sysOnly, "CREATE")).toBe(true);
    expect(canDictAction(sysOnly, "UPDATE")).toBe(true);
    expect(canDictAction(sysOnly, "DELETE")).toBe(false);

    const legacyOnly = [{ resource: "DICTIONARY", actions: ["CREATE", "UPDATE"] }];
    expect(canDictAction(legacyOnly, "CREATE")).toBe(true);
    expect(canDictAction(legacyOnly, "UPDATE")).toBe(true);
    expect(canDictAction(undefined, "CREATE")).toBe(false);
  });

  it("EXPORT 只认 SYSTEM_CONFIG.EXPORT，不认 DICTIONARY.EXPORT", () => {
    expect(canDictAction([{ resource: "DICTIONARY", actions: ["EXPORT", "READ", "CREATE", "UPDATE"] }], "EXPORT")).toBe(false);
    expect(canDictAction([{ resource: "SYSTEM_CONFIG", actions: ["EXPORT"] }], "EXPORT")).toBe(true);
  });

  it("变更记录按钮只认 OPERATION_LOG.READ", () => {
    expect(canViewOperationLog([{ resource: "OPERATION_LOG", actions: ["READ"] }])).toBe(true);
    expect(canViewOperationLog([{ resource: "OPERATION_LOG", actions: ["EXPORT"] }])).toBe(false);
    expect(canViewOperationLog([{ resource: "SYSTEM_CONFIG", actions: ["READ"] }])).toBe(false);
    expect(hasResourceAction(undefined, "OPERATION_LOG", "READ")).toBe(false);
  });
});

describe("类目菜单分组与 selected 兜底", () => {
  it("未加载 summary 时按注册表顺序给出三组共 17 项（5/10/2）", () => {
    const groups = buildCategoryMenuGroups([]);
    expect(groups.map((g) => g.label)).toEqual(["可维护字典", "系统内置枚举", "历史归档"]);
    expect(groups.map((g) => g.items.length)).toEqual([5, 10, 2]);
    expect(groups.flatMap((g) => g.items)).toHaveLength(17);
    expect(groups[0]?.items[0]).toMatchObject({ category: "CUSTOMER_INDUSTRY", label: "客户行业", total: null });
    expect(groups[2]?.items[0]).toMatchObject({ category: "FOLLOW_METHOD", deprecated: true });
  });

  it("加载 summary 后使用 summary 的 total 计数", () => {
    const summaries = [makeSummary({ category: "CUSTOMER_INDUSTRY", label: "客户行业", total: 42, activeCount: 40 })];
    const groups = buildCategoryMenuGroups(summaries);
    expect(groups[0]?.items[0]?.total).toBe(42);
    expect(groups[0]?.items[1]?.total).toBeNull();
  });

  it("resolveSelectedCategory：合法保留，非法兜底第一个可维护类目", () => {
    const summaries = [
      makeSummary({ category: "CONTRACT_TYPE", group: "editable" }),
      makeSummary({ category: "CUSTOMER_INDUSTRY", group: "editable" }),
      makeSummary({ category: "REGION", group: "system", readonly: true }),
    ];
    expect(resolveSelectedCategory("CUSTOMER_INDUSTRY", summaries)).toBe("CUSTOMER_INDUSTRY");
    expect(resolveSelectedCategory("REGION", summaries)).toBe("REGION");
    expect(resolveSelectedCategory("NOT_EXIST", summaries)).toBe("CONTRACT_TYPE");
    // 合法类目但不在本次 summary 中时也兜底第一个可维护项
    expect(resolveSelectedCategory("SERVICE_TYPE", summaries)).toBe("CONTRACT_TYPE");
    expect(resolveSelectedCategory("NOT_EXIST", [])).toBe("CUSTOMER_INDUSTRY");
  });
});

describe("URL 构造与导入文件校验", () => {
  it("REGION 树 URL 常量固定且不携带分页/停用参数", () => {
    expect(REGION_TREE_URL).toBe("/api/dictionaries?category=REGION&tree=true");
  });

  it("普通分页 URL：keyword 仅非空时拼接并去首尾空格", () => {
    const blank = buildDictListUrl({ category: "CUSTOMER_INDUSTRY", includeInactive: true, keyword: "   ", page: 1, pageSize: 50 });
    const u1 = new URL(blank, "http://localhost");
    expect(u1.pathname).toBe("/api/dictionaries");
    expect(u1.searchParams.has("keyword")).toBe(false);
    expect(u1.searchParams.get("includeInactive")).toBe("true");
    expect(u1.searchParams.get("pageSize")).toBe("50");

    const withKw = buildDictListUrl({ category: "SERVICE_TYPE", includeInactive: false, keyword: "  安全  ", page: 2, pageSize: 100 });
    const u2 = new URL(withKw, "http://localhost");
    expect(u2.searchParams.get("keyword")).toBe("安全");
    expect(u2.searchParams.get("includeInactive")).toBe("false");
    expect(u2.searchParams.get("page")).toBe("2");
  });

  it("validateImportFile：仅允许 .xlsx（不区分大小写）且 ≤ 2MB", () => {
    expect(validateImportFile({ name: "a.xlsx", size: 1024 })).toBeNull();
    expect(validateImportFile({ name: "A.XLSX", size: 2 * 1024 * 1024 })).toBeNull();
    expect(validateImportFile({ name: "a.xls", size: 10 })).toBeTruthy();
    expect(validateImportFile({ name: "a.csv", size: 10 })).toBeTruthy();
    expect(validateImportFile({ name: "a.xlsx", size: 2 * 1024 * 1024 + 1 })).toBe("文件大小不能超过 2MB");
  });
});
