import { DICT_CATEGORY_SPECS, type DictGroup } from "@/lib/dictionary/registry";
import type { PreviewImportRow } from "@/server/services/admin/dictionary-import";
import type { DictRow } from "./DictTableView";

export type DictManageRow = DictRow & { usageCount?: number | null; updatedAt?: string };

export type CategorySummary = {
  category: string;
  label: string;
  group: DictGroup;
  readonly: boolean;
  deprecated: boolean;
  total: number;
  activeCount: number;
};

export type PermissionLike = {
  resource: string;
  actions: readonly string[];
};

export type DictTreeNodeLike = {
  id: string;
  code: string;
  label: string;
  parentCode: string | null;
  isActive: boolean;
  children?: DictTreeNodeLike[] | null;
};

export type DictMenuGroupData = {
  group: DictGroup;
  label: string;
  items: Array<{
    category: string;
    label: string;
    total: number | null;
    deprecated: boolean;
  }>;
};

export type ImportCommitRow = {
  code: string;
  label: string;
  sort?: number;
};

export const DEFAULT_DICT_CATEGORY = "CUSTOMER_INDUSTRY";
export const REGION_TREE_URL = "/api/dictionaries?category=REGION&tree=true";
export const MAX_IMPORT_FILE_SIZE = 2 * 1024 * 1024;

export function hasResourceAction(
  perms: readonly PermissionLike[] | undefined,
  resource: string,
  action: string,
): boolean {
  return (perms ?? []).some((p) => p.resource === resource && p.actions.includes(action));
}

/**
 * 与 requireDictManage 对齐：
 * - 非 EXPORT 操作：SYSTEM_CONFIG 对应 action 或旧 DICTIONARY 对应 action 任一即可
 * - EXPORT：只认 SYSTEM_CONFIG.EXPORT
 */
export function canDictAction(perms: readonly PermissionLike[] | undefined, action: string): boolean {
  if (action === "EXPORT") return hasResourceAction(perms, "SYSTEM_CONFIG", "EXPORT");
  return (
    hasResourceAction(perms, "SYSTEM_CONFIG", action) ||
    hasResourceAction(perms, "DICTIONARY", action)
  );
}

/** 变更记录接口服务端卡 OPERATION_LOG.READ，不做 DICTIONARY 回退 */
export function canViewOperationLog(perms: readonly PermissionLike[] | undefined): boolean {
  return hasResourceAction(perms, "OPERATION_LOG", "READ");
}

/** 将 REGION DictTreeNode[]（仅含启用节点、无 sort/createdAt/usageCount）按前序遍历拍平为完整行 */
export function flattenRegionTree(
  nodes: readonly DictTreeNodeLike[] | null | undefined,
  category = "REGION",
): DictManageRow[] {
  const out: DictManageRow[] = [];
  const walk = (list: readonly DictTreeNodeLike[]) => {
    for (const n of list) {
      out.push({
        id: n.id,
        category,
        code: n.code,
        label: n.label,
        sort: 0,
        isActive: n.isActive,
        parentCode: n.parentCode,
        createdAt: "",
        usageCount: null,
      });
      if (n.children && n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes ?? []);
  return out;
}

export function buildCategoryMenuGroups(summaries: readonly CategorySummary[]): DictMenuGroupData[] {
  const summaryMap = new Map(summaries.map((s) => [s.category, s]));
  const groups: Array<{ group: DictGroup; label: string }> = [
    { group: "editable", label: "可维护字典" },
    { group: "system", label: "系统内置枚举" },
    { group: "archived", label: "历史归档" },
  ];
  const specs = Object.values(DICT_CATEGORY_SPECS);
  return groups
    .map(({ group, label }) => ({
      group,
      label,
      items: specs
        .filter((s) => s.group === group)
        .map((s) => {
          const summary = summaryMap.get(s.category);
          return {
            category: s.category,
            label: summary?.label ?? s.label,
            total: summary ? summary.total : null,
            deprecated: Boolean(s.deprecated ?? summary?.deprecated),
          };
        }),
    }))
    .filter((g) => g.items.length > 0);
}

export function resolveSelectedCategory(
  current: string,
  summaries: readonly CategorySummary[],
): string {
  const inRegistry = Object.prototype.hasOwnProperty.call(DICT_CATEGORY_SPECS, current);
  const inSummary = summaries.length === 0 || summaries.some((s) => s.category === current);
  if (inRegistry && inSummary) return current;
  const firstEditableSummary = summaries.find(
    (s) => s.group === "editable" && Object.prototype.hasOwnProperty.call(DICT_CATEGORY_SPECS, s.category),
  );
  if (firstEditableSummary) return firstEditableSummary.category;
  const firstEditableSpec = Object.values(DICT_CATEGORY_SPECS).find((s) => s.group === "editable");
  return firstEditableSpec?.category ?? DEFAULT_DICT_CATEGORY;
}

/**
 * 当前页内上移/下移一行（不可变交换相邻项）：
 * - sort 全部互异：沿用原 sort 多重集升序序列赋给新顺序第 i 项
 * - 存在重复 sort（如大量默认 sort=0）：整页按基准 start（sortedSorts[0] ?? 0）步长 10 重编号为互异整数，
 *   若最大值超过 9999 则回退为 i（0,1,2...），保证服务端按 sort asc, code asc 排序严格等于目标交换顺序
 * 不修改入参数组或行对象；越界或无需调整时返回 null。
 */
export function planMoveRow(
  rows: readonly Pick<DictManageRow, "id" | "code" | "sort">[],
  index: number,
  direction: "up" | "down",
): { items: Array<{ id: string; sort: number }> } | null {
  if (index < 0 || index >= rows.length) return null;
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= rows.length) return null;

  const next = [...rows];
  const a = next[index];
  const b = next[target];
  if (!a || !b) return null;
  next[index] = b;
  next[target] = a;

  const sortedSorts = rows.map((r) => r.sort).sort((x, y) => x - y);
  const hasDuplicateSort = sortedSorts.some((s, i) => i > 0 && s === sortedSorts[i - 1]);

  if (!hasDuplicateSort) {
    return {
      items: next.map((r, i) => ({ id: r.id, sort: sortedSorts[i] ?? r.sort })),
    };
  }

  const start = Math.max(0, Math.floor(sortedSorts[0] ?? 0));
  const maxSort = start + (next.length - 1) * 10;
  const useStep = maxSort <= 9999;
  return {
    items: next.map((r, i) => ({
      id: r.id,
      sort: useStep ? start + i * 10 : i,
    })),
  };
}

/** 普通分页查询 URL：keyword 非空（去首尾空格后）才拼 */
export function buildDictListUrl(params: {
  category: string;
  includeInactive: boolean;
  keyword: string;
  page: number;
  pageSize: number;
}): string {
  const qs = new URLSearchParams();
  qs.set("category", params.category);
  qs.set("includeInactive", params.includeInactive ? "true" : "false");
  qs.set("page", String(params.page));
  qs.set("pageSize", String(params.pageSize));
  const kw = params.keyword.trim();
  if (kw) qs.set("keyword", kw);
  return `/api/dictionaries?${qs.toString()}`;
}

/**
 * 导入提交行映射：过滤 error 行；sort 未提供时不携带 sort 键（保留服务端原排序），sort=0 必须保留。
 */
export function buildImportCommitRows(rows: readonly PreviewImportRow[]): ImportCommitRow[] {
  return rows
    .filter((r) => r.action !== "error")
    .map((r) => ({
      code: r.code,
      label: r.label,
      ...(r.sort !== undefined ? { sort: r.sort } : {}),
    }));
}

export function validateImportFile(file: { name: string; size: number }): string | null {
  if (!file.name.toLowerCase().endsWith(".xlsx")) return "仅支持 .xlsx 格式文件";
  if (file.size > MAX_IMPORT_FILE_SIZE) return "文件大小不能超过 2MB";
  return null;
}
