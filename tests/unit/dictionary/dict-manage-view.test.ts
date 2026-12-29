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
  planSwapReorder,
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

describe("planSwapReorder：当前页相邻交换与 sort 重排", () => {
  const rows: DictManageRow[] = [
    { id: "a", category: "CUSTOMER_INDUSTRY", code: "A", label: "甲", sort: 10, isActive: true, parentCode: null, createdAt: "c1", usageCount: 3, updatedAt: "u1" },
    { id: "b", category: "CUSTOMER_INDUSTRY", code: "B", label: "乙", sort: 20, isActive: true, parentCode: null, createdAt: "c2", usageCount: 0, updatedAt: "u2" },
    { id: "c", category: "CUSTOMER_INDUSTRY", code: "C", label: "丙", sort: 5, isActive: true, parentCode: null, createdAt: "c3", usageCount: 1, updatedAt: "u3" },
  ];
  for (const r of rows) Object.freeze(r);
  Object.freeze(rows);

  it("下移第一行：不可变交换位置并按原 sort 升序序列重新赋值，不改入参", () => {
    const beforeSnapshot = JSON.parse(JSON.stringify(rows));
    const plan = planSwapReorder(rows, 0, "down");
    expect(plan).not.toBeNull();
    expect(plan!.nextRows.map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(plan!.items).toEqual([
      { id: "b", sort: 5 },
      { id: "a", sort: 10 },
      { id: "c", sort: 20 },
    ]);
    expect(plan!.nextRows[1]).toMatchObject({ id: "a", usageCount: 3, label: "甲", updatedAt: "u1" });
    expect(plan!.nextRows[0]).not.toBe(rows[1]);
    expect(rows).toEqual(beforeSnapshot);
  });

  it("上移末行边界内生效；首尾越界返回 null", () => {
    const last = planSwapReorder(rows, 2, "up");
    expect(last?.nextRows.map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(last?.items).toEqual([
      { id: "a", sort: 5 },
      { id: "c", sort: 10 },
      { id: "b", sort: 20 },
    ]);

    expect(planSwapReorder(rows, 0, "up")).toBeNull();
    expect(planSwapReorder(rows, rows.length - 1, "down")).toBeNull();
    expect(planSwapReorder(rows, -1, "up")).toBeNull();
    expect(planSwapReorder(rows, rows.length, "down")).toBeNull();
    expect(planSwapReorder([], 0, "up")).toBeNull();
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
