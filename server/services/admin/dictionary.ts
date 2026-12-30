// 数据字典服务
// - 16 类白名单（不允许新建 category）
// - 仅 5 个可维护类目可写 (lib/dictionary/registry.ts isDictEditable)，系统只读与历史归档类目拒写
// - 增/改/启停/重排；删除 = 软停用 isActive=false
// - 客户/合同等业务表 code 外键悬空风险,不允许硬删
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { RESOURCE, ACTION, hasPermission, type Action } from "@/lib/shared/permissions";
import { ALLOWED_DICTIONARY_CATEGORIES } from "@/lib/dictionary/categories";
import { isDictEditable, getDictSpec, DICT_CATEGORY_SPECS, type DictGroup } from "@/lib/dictionary/registry";
import { audit } from "@/server/audit";
import type { Prisma } from "@prisma/client";

function assertAllowedCategory(cat: string) {
  if (!(ALLOWED_DICTIONARY_CATEGORIES as readonly string[]).includes(cat)) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `不支持的 category: ${cat}`,
      400
    );
  }
}

function assertWritableCategory(cat: string) {
  if (!isDictEditable(cat)) {
    throw new ApiError(
      ERROR_CODES.FORBIDDEN,
      `类目 ${cat} 由系统控制或已归档，不可在数据字典中修改`,
      403
    );
  }
}

export async function requireDictManage(actor: SessionUser, action: Action): Promise<void> {
  const resourceOk = hasPermission(actor.roleCode, RESOURCE.SYSTEM_CONFIG, action);
  const legacyOk = action !== ACTION.EXPORT && hasPermission(actor.roleCode, RESOURCE.DICTIONARY, action);
  if (!resourceOk && !legacyOk) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, `无权限执行字典 ${action} 操作`, 403);
  }
}

export async function listAll(
  user: SessionUser,
  params: { category?: string; includeInactive?: boolean; keyword?: string; page?: number; pageSize?: number }
) {
  await requireDictManage(user, ACTION.READ);
  const { category, includeInactive, keyword, page = 1, pageSize = 100 } = params;
  if (category) assertAllowedCategory(category);
  const where: Prisma.DictionaryWhereInput = {
    ...(category ? { category } : {}),
    ...(includeInactive ? {} : { isActive: true }),
    ...(keyword
      ? {
          OR: [
            { code: { contains: keyword, mode: "insensitive" } },
            { label: { contains: keyword, mode: "insensitive" } }
          ]
        }
      : {})
  };
  const [list, total] = await Promise.all([
    prisma.dictionary.findMany({
      where,
      orderBy: [{ category: "asc" }, { sort: "asc" }, { code: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize
    }),
    prisma.dictionary.count({ where })
  ]);
  if (category && isDictEditable(category)) {
    const counts = await countUsagesByCode(category, list.map((r) => r.code));
    return {
      list: list.map((r) => ({ ...r, usageCount: counts[r.code] ?? 0 })),
      total,
      page,
      pageSize,
    };
  }
  return {
    list: list.map((r) => ({ ...r, usageCount: null })),
    total,
    page,
    pageSize,
  };
}

export type DictSummaryItem = {
  category: string;
  label: string;
  group: DictGroup;
  readonly: boolean;
  deprecated: boolean;
  total: number;
  activeCount: number;
};

/** 17 个类目汇总（含系统/归档类目），单次 groupBy 聚合避免 N+1 */
export async function getDictSummary(user: SessionUser): Promise<DictSummaryItem[]> {
  await requireDictManage(user, ACTION.READ);
  const groups = await prisma.dictionary.groupBy({
    by: ["category", "isActive"],
    _count: { _all: true },
  });
  const stats = new Map<string, { total: number; activeCount: number }>();
  for (const g of groups) {
    const cur = stats.get(g.category) ?? { total: 0, activeCount: 0 };
    cur.total += g._count._all;
    if (g.isActive) cur.activeCount += g._count._all;
    stats.set(g.category, cur);
  }
  return Object.values(DICT_CATEGORY_SPECS).map((spec) => {
    const s = stats.get(spec.category) ?? { total: 0, activeCount: 0 };
    return {
      category: spec.category,
      label: spec.label,
      group: spec.group,
      readonly: spec.readonly,
      deprecated: Boolean(spec.deprecated),
      total: s.total,
      activeCount: s.activeCount,
    };
  });
}

function mergeGroupCounts(rows: Array<Record<string, unknown>>, field: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const code = row[field];
    if (typeof code !== "string") continue;
    const count = (row._count as { _all?: number } | undefined)?._all ?? 0;
    out[code] = (out[code] ?? 0) + count;
  }
  return out;
}

/** 按绑定模型统计各字典 code 的业务引用数（排除软删记录；员工档案额外排除已删用户） */
export async function countUsagesByCode(
  category: string,
  codes: string[],
): Promise<Record<string, number>> {
  const binding = getDictSpec(category)?.binding;
  if (!binding || codes.length === 0) return {};

  if (binding.model === "customer") {
    const groups = await prisma.customer.groupBy({
      by: [binding.field] as Prisma.CustomerScalarFieldEnum[],
      where: { [binding.field]: { in: codes }, deletedAt: null } as Prisma.CustomerWhereInput,
      _count: { _all: true },
    });
    return mergeGroupCounts(groups, binding.field);
  }
  if (binding.model === "contract") {
    const groups = await prisma.contract.groupBy({
      by: [binding.field] as Prisma.ContractScalarFieldEnum[],
      where: { [binding.field]: { in: codes }, deletedAt: null } as Prisma.ContractWhereInput,
      _count: { _all: true },
    });
    return mergeGroupCounts(groups, binding.field);
  }
  const groups = await prisma.employeeProfile.groupBy({
    by: [binding.field] as Prisma.EmployeeProfileScalarFieldEnum[],
    where: {
      [binding.field]: { in: codes },
      deletedAt: null,
      user: { deletedAt: null },
    } as Prisma.EmployeeProfileWhereInput,
    _count: { _all: true },
  });
  return mergeGroupCounts(groups, binding.field);
}

export type DictUsageItem = { id: string; title: string; subtitle: string; href: string };

const CONTRACT_STATUS_LABELS: Record<string, string> = {
  DRAFT: "草稿",
  ACTIVE: "生效中",
  CLOSED: "已完结",
};

/** 查询某字典项在绑定业务表中的引用明细（分页 + 跳转链接） */
export async function getDictUsages(
  user: SessionUser,
  id: string,
  params: { page: number; pageSize: number },
): Promise<{ total: number; list: DictUsageItem[] }> {
  await requireDictManage(user, ACTION.READ);
  const dictRow = await prisma.dictionary.findUnique({ where: { id } });
  if (!dictRow) throw new ApiError(ERROR_CODES.NOT_FOUND, "字典项不存在", 404);
  const binding = getDictSpec(dictRow.category)?.binding;
  if (!binding) return { total: 0, list: [] };

  const { page, pageSize } = params;
  const skip = (page - 1) * pageSize;
  const take = pageSize;

  if (binding.model === "customer") {
    const where = { [binding.field]: dictRow.code, deletedAt: null } as Prisma.CustomerWhereInput;
    const [rows, total] = await Promise.all([
      prisma.customer.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
      prisma.customer.count({ where }),
    ]);
    return {
      total,
      list: rows.map((r) => ({
        id: r.id,
        title: r.name,
        subtitle: "客户编号 " + r.code,
        href: "/customers/" + r.id,
      })),
    };
  }

  if (binding.model === "contract") {
    const where = { [binding.field]: dictRow.code, deletedAt: null } as Prisma.ContractWhereInput;
    const [rows, total] = await Promise.all([
      prisma.contract.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
      prisma.contract.count({ where }),
    ]);
    return {
      total,
      list: rows.map((r) => ({
        id: r.id,
        title: r.contractNo + " · " + r.title,
        subtitle: "合同状态 " + (CONTRACT_STATUS_LABELS[r.status] ?? r.status),
        href: "/contracts/" + r.id,
      })),
    };
  }

  const where = {
    [binding.field]: dictRow.code,
    deletedAt: null,
    user: { deletedAt: null },
  } as Prisma.EmployeeProfileWhereInput;
  const [rows, total] = await Promise.all([
    prisma.employeeProfile.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take,
      include: { user: { select: { id: true, name: true, employeeNo: true } } },
    }),
    prisma.employeeProfile.count({ where }),
  ]);
  const list: DictUsageItem[] = [];
  for (const r of rows) {
    const u = r.user as { id: string; name: string; employeeNo: string } | null | undefined;
    if (!u) continue;
    list.push({
      id: u.id,
      title: u.name,
      subtitle: "工号 " + u.employeeNo,
      href: "/admin/users/" + u.id,
    });
  }
  return { total, list };
}

/** 批量启用/停用：仅限同一可维护类目，事务内更新并写审计，任一项不合规整体拒绝 */
export async function batchSetDictStatus(
  actor: SessionUser,
  ids: string[],
  isActive: boolean,
): Promise<{ updated: number; isActive: boolean }> {
  await requireDictManage(actor, ACTION.UPDATE);
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0 || uniqueIds.length > 200) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "批量操作 ID 数量须为 1-200 条", 400);
  }
  const rows = await prisma.dictionary.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, category: true, code: true },
  });
  const categories = new Set(rows.map((r) => r.category));
  if (
    rows.length !== uniqueIds.length ||
    categories.size !== 1 ||
    rows.some((r) => !isDictEditable(r.category))
  ) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅支持同一可维护类目下的字典项批量启停", 400);
  }
  const category = rows[0]!.category;
  const res = await prisma.$transaction(async (tx) => {
    const r = await tx.dictionary.updateMany({
      where: { id: { in: uniqueIds } },
      data: { isActive },
    });
    await audit(tx, {
      actorId: actor.id,
      action: isActive ? "DICT_BATCH_ENABLE" : "DICT_BATCH_DISABLE",
      entity: "Dictionary",
      entityId: category,
      after: { category, isActive, count: r.count, ids: rows.map((row) => row.id), codes: rows.map((row) => row.code) },
    });
    return r;
  });
  return { updated: res.count, isActive };
}

export async function getDict(user: SessionUser, id: string) {
  await requireDictManage(user, ACTION.READ);
  const d = await prisma.dictionary.findUnique({ where: { id } });
  if (!d) throw new ApiError(ERROR_CODES.NOT_FOUND, "字典项不存在", 404);
  return d;
}

/** 全量 code -> label 映射（含停用项，供业务列表/详情回显历史值），权限由路由层 session 保证 */
export async function getDictLabelMap(_user: SessionUser, category: string): Promise<Record<string, string>> {
  const rows = await prisma.dictionary.findMany({
    where: { category },
    select: { code: true, label: true },
    orderBy: [{ sort: "asc" }, { code: "asc" }]
  });
  const map: Record<string, string> = {};
  for (const r of rows) map[r.code] = r.label;
  return map;
}

export type DictCreateInput = {
  category: string;
  code: string;
  label: string;
  parentCode?: string | null;
  sort?: number;
};

export async function createDict(actor: SessionUser, input: DictCreateInput) {
  await requireDictManage(actor, ACTION.CREATE);
  assertAllowedCategory(input.category);
  assertWritableCategory(input.category);
  const dup = await prisma.dictionary.findUnique({
    where: { category_code: { category: input.category, code: input.code } }
  });
  if (dup) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `字典 ${input.category}.${input.code} 已存在`,
      409
    );
  }
  // 父级 code (如果传了) 必须同 category 且存在
  let resolvedParent: string | null = null;
  if (input.parentCode) {
    const parent = await prisma.dictionary.findUnique({
      where: { category_code: { category: input.category, code: input.parentCode } },
      select: { code: true }
    });
    if (!parent) {
      throw new ApiError(
        ERROR_CODES.VALIDATION_FAILED,
        `父级字典 ${input.category}.${input.parentCode} 不存在`,
        400
      );
    }
    resolvedParent = parent.code;
  }
  const d = await prisma.dictionary.create({
    data: {
      category: input.category,
      code: input.code,
      label: input.label,
      parentCode: resolvedParent,
      sort: input.sort ?? 0
    }
  });
  await audit(prisma, {
    actorId: actor.id,
    action: "DICTIONARY_CREATE",
    entity: "Dictionary",
    entityId: d.id,
    after: { category: d.category, code: d.code, label: d.label, parentCode: d.parentCode }
  });
  return d;
}

export type DictUpdateInput = Partial<{
  label: string;
  sort: number;
  isActive: boolean;
}>;

export async function updateDict(actor: SessionUser, id: string, input: DictUpdateInput) {
  await requireDictManage(actor, ACTION.UPDATE);
  const existing = await prisma.dictionary.findUnique({ where: { id } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "字典项不存在", 404);
  assertWritableCategory(existing.category);
  const updated = await prisma.dictionary.update({
    where: { id },
    data: {
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.sort !== undefined ? { sort: input.sort } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {})
    }
  });
  await audit(prisma, {
    actorId: actor.id,
    action: "DICTIONARY_UPDATE",
    entity: "Dictionary",
    entityId: id,
    before: { category: existing.category, label: existing.label, isActive: existing.isActive, sort: existing.sort },
    after: { category: existing.category, label: updated.label, isActive: updated.isActive, sort: updated.sort }
  });
  return updated;
}

/** 软停用 = isActive=false;不物理删,避免业务表外键悬空 */
export async function softDisableDict(actor: SessionUser, id: string) {
  await requireDictManage(actor, ACTION.DELETE);
  const existing = await prisma.dictionary.findUnique({ where: { id } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "字典项不存在", 404);
  assertWritableCategory(existing.category);
  if (!existing.isActive) return existing; // noop
  const updated = await prisma.dictionary.update({
    where: { id },
    data: { isActive: false }
  });
  await audit(prisma, {
    actorId: actor.id,
    action: "DICTIONARY_DISABLE",
    entity: "Dictionary",
    entityId: id,
    before: { category: existing.category, label: existing.label, isActive: existing.isActive },
    after: { category: existing.category, label: existing.label, isActive: false }
  });
  return updated;
}

export async function reorder(
  actor: SessionUser,
  items: { id: string; sort: number }[]
) {
  await requireDictManage(actor, ACTION.UPDATE);
  const rows = await prisma.dictionary.findMany({
    where: { id: { in: items.map((i) => i.id) } },
    select: { id: true, category: true, sort: true }
  });
  for (const r of rows) assertWritableCategory(r.category);
  const cat = rows[0]?.category ?? null;
  const beforeSorts: Record<string, number> = {};
  for (const r of rows) beforeSorts[r.id] = r.sort;
  // 继承 beforeSorts 键序，保证幂等重排在 JSON 对比下也不产生伪差异
  const afterSorts: Record<string, number> = { ...beforeSorts };
  for (const it of items) afterSorts[it.id] = it.sort;
  // 事务内逐条 update,任一失败回滚
  await prisma.$transaction(async (tx) => {
    for (const it of items) {
      await tx.dictionary.update({
        where: { id: it.id },
        data: { sort: it.sort }
      });
    }
  });
  await audit(prisma, {
    actorId: actor.id,
    action: "DICTIONARY_REORDER",
    entity: "Dictionary",
    entityId: items.map((i) => i.id).join(","),
    before: { category: cat, sorts: beforeSorts },
    after: { category: cat, sorts: afterSorts }
  });
  return { ok: true, count: items.length };
}
