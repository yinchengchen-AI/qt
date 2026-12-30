import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  dictFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  dictFindUnique: vi.fn(),
  dictCount: vi.fn(async () => 2),
  dictGroupBy: vi.fn(async () => [
    { category: "CUSTOMER_INDUSTRY", isActive: true, _count: { _all: 3 } },
    { category: "CUSTOMER_INDUSTRY", isActive: false, _count: { _all: 1 } },
  ]),
  dictUpdateMany: vi.fn(async () => ({ count: 2 })),
  customerGroupBy: vi.fn(async () => [{ industry: "CHEM", _count: { _all: 5 } }]),
  customerFindMany: vi.fn(async () => [{ id: "c1", name: "化工客户", code: "KH001" }]),
  customerCount: vi.fn(async () => 5),
  contractGroupBy: vi.fn(async () => [] as Array<Record<string, unknown>>),
  contractFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  contractCount: vi.fn(async () => 0),
  employeeGroupBy: vi.fn(async () => [] as Array<Record<string, unknown>>),
  employeeFindMany: vi.fn(async () => [] as Array<Record<string, unknown>>),
  employeeCount: vi.fn(async () => 0),
  txUpdateMany: vi.fn(async () => ({ count: 2 })),
  transaction: vi.fn(),
  audit: vi.fn(async () => ({})),
  requireSession: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    dictionary: {
      findMany: mocks.dictFindMany,
      findUnique: mocks.dictFindUnique,
      count: mocks.dictCount,
      groupBy: mocks.dictGroupBy,
      updateMany: mocks.dictUpdateMany,
    },
    customer: { groupBy: mocks.customerGroupBy, findMany: mocks.customerFindMany, count: mocks.customerCount },
    contract: { groupBy: mocks.contractGroupBy, findMany: mocks.contractFindMany, count: mocks.contractCount },
    employeeProfile: { groupBy: mocks.employeeGroupBy, findMany: mocks.employeeFindMany, count: mocks.employeeCount },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/auth/session", () => ({ requireSession: mocks.requireSession }));

import {
  getDictSummary,
  getDictUsages,
  countUsagesByCode,
  batchSetDictStatus,
  listAll,
} from "@/server/services/admin/dictionary";
import { GET as listDictsGET } from "@/app/api/dictionaries/route";
import { GET as dictUsagesGET } from "@/app/api/dictionaries/[id]/usages/route";
import { POST as batchStatusPOST } from "@/app/api/dictionaries/batch-status/route";
import { DICT_CATEGORY_SPECS } from "@/lib/dictionary/registry";
import {
  shortActionLabel,
  shortActionTone,
  entityHref,
  entityLabel,
  fieldLabel,
} from "@/lib/operation-log/format";
import {
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
  setRuntimePermissions,
} from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const OPS = { id: "ops-1", roleCode: "OPS" } as unknown as SessionUser;

describe("字典汇总、引用计数与批量启停", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.dictFindMany.mockReset().mockResolvedValue([]);
    mocks.dictFindUnique.mockReset().mockResolvedValue(null);
    mocks.dictCount.mockReset().mockResolvedValue(2);
    mocks.dictGroupBy.mockReset().mockResolvedValue([
      { category: "CUSTOMER_INDUSTRY", isActive: true, _count: { _all: 3 } },
      { category: "CUSTOMER_INDUSTRY", isActive: false, _count: { _all: 1 } },
    ]);
    mocks.dictUpdateMany.mockReset().mockResolvedValue({ count: 2 });
    mocks.customerGroupBy.mockReset().mockResolvedValue([{ industry: "CHEM", _count: { _all: 5 } }]);
    mocks.customerFindMany.mockReset().mockResolvedValue([{ id: "c1", name: "化工客户", code: "KH001" }]);
    mocks.customerCount.mockReset().mockResolvedValue(5);
    mocks.contractGroupBy.mockReset().mockResolvedValue([]);
    mocks.contractFindMany.mockReset().mockResolvedValue([]);
    mocks.contractCount.mockReset().mockResolvedValue(0);
    mocks.employeeGroupBy.mockReset().mockResolvedValue([]);
    mocks.employeeFindMany.mockReset().mockResolvedValue([]);
    mocks.employeeCount.mockReset().mockResolvedValue(0);
    mocks.txUpdateMany.mockReset().mockResolvedValue({ count: 2 });
    mocks.transaction.mockReset().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ dictionary: { updateMany: mocks.txUpdateMany } }),
    );
    mocks.audit.mockReset().mockResolvedValue({});
    mocks.requireSession.mockReset().mockResolvedValue(OPS);
    setRuntimePermissions("OPS", [
      { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.CREATE, ACTION.UPDATE] },
    ]);
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it("getDictSummary 返回 17 个类目且一次 groupBy 聚合", async () => {
    const list = await getDictSummary(OPS);
    expect(list).toHaveLength(17);
    expect(list.map((x) => x.category)).toEqual(Object.values(DICT_CATEGORY_SPECS).map((s) => s.category));
    expect(list.find((x) => x.category === "CUSTOMER_INDUSTRY")).toMatchObject({
      label: DICT_CATEGORY_SPECS.CUSTOMER_INDUSTRY?.label,
      total: 4,
      activeCount: 3,
      group: "editable",
      readonly: false,
      deprecated: false,
    });
    // 未出现在 groupBy 结果里的类目默认 0；归档类目 deprecated=true，系统类目 readonly=true
    expect(list.find((x) => x.category === "SERVICE_TYPE")).toMatchObject({
      total: 0,
      activeCount: 0,
      group: "editable",
      readonly: false,
      deprecated: false,
    });
    expect(list.find((x) => x.category === "CONTRACT_STATUS")).toMatchObject({
      group: "system",
      readonly: true,
      deprecated: false,
    });
    expect(list.find((x) => x.category === "FOLLOW_METHOD")).toMatchObject({
      group: "archived",
      readonly: true,
      deprecated: true,
    });
    expect(mocks.dictGroupBy).toHaveBeenCalledTimes(1);
    expect(mocks.dictGroupBy).toHaveBeenCalledWith({
      by: ["category", "isActive"],
      _count: { _all: true },
    });
    expect(mocks.dictFindMany).not.toHaveBeenCalled();
  });

  it("getDictSummary / getDictUsages / batchSetDictStatus 校验对应权限", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }]);
    await expect(batchSetDictStatus(OPS, ["d1"], true)).rejects.toMatchObject({ status: 403 });

    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.UPDATE] }]);
    await expect(getDictSummary(OPS)).rejects.toMatchObject({ status: 403 });
    await expect(getDictUsages(OPS, "d1", { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });
    expect(mocks.dictGroupBy).not.toHaveBeenCalled();
    expect(mocks.dictFindUnique).not.toHaveBeenCalled();
  });

  it("countUsagesByCode 对无 binding 或空 codes 直接返回空对象且不查库", async () => {
    await expect(countUsagesByCode("CONTRACT_STATUS", ["DRAFT"])).resolves.toEqual({});
    await expect(countUsagesByCode("CUSTOMER_INDUSTRY", [])).resolves.toEqual({});
    expect(mocks.customerGroupBy).not.toHaveBeenCalled();
    expect(mocks.contractGroupBy).not.toHaveBeenCalled();
    expect(mocks.employeeGroupBy).not.toHaveBeenCalled();
  });

  it("countUsagesByCode 按模型生成 where 并聚合同 code 计数（排除软删与已删用户）", async () => {
    mocks.contractGroupBy.mockResolvedValueOnce([
      { serviceType: "SAFETY", _count: { _all: 7 } },
      { serviceType: "TRAIN", _count: { _all: 2 } },
    ]);
    const contractCounts = await countUsagesByCode("SERVICE_TYPE", ["SAFETY", "TRAIN"]);
    expect(contractCounts).toEqual({ SAFETY: 7, TRAIN: 2 });
    expect(mocks.contractGroupBy).toHaveBeenCalledWith({
      by: ["serviceType"],
      where: { serviceType: { in: ["SAFETY", "TRAIN"] }, deletedAt: null },
      _count: { _all: true },
    });

    mocks.employeeGroupBy.mockResolvedValueOnce([{ education: "BACHELOR", _count: { _all: 12 } }]);
    const empCounts = await countUsagesByCode("EDUCATION_LEVEL", ["BACHELOR"]);
    expect(empCounts).toEqual({ BACHELOR: 12 });
    expect(mocks.employeeGroupBy).toHaveBeenCalledWith({
      by: ["education"],
      where: { education: { in: ["BACHELOR"] }, deletedAt: null, user: { deletedAt: null } },
      _count: { _all: true },
    });
  });

  it("listAll 对可维护类目附加 usageCount", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM", label: "化工", sort: 0, isActive: true },
      { id: "d2", category: "CUSTOMER_INDUSTRY", code: "MED", label: "医药", sort: 1, isActive: true },
    ]);
    mocks.dictCount.mockResolvedValueOnce(2);
    const res = await listAll(OPS, { category: "CUSTOMER_INDUSTRY", includeInactive: true, page: 1, pageSize: 20 });
    const rows = res.list as Array<Record<string, unknown>>;
    expect(res).toMatchObject({ total: 2, page: 1, pageSize: 20 });
    expect(rows[0]).toMatchObject({ id: "d1", label: "化工", usageCount: 5 });
    expect(rows[1]?.usageCount).toBe(0);
    expect(mocks.customerGroupBy).toHaveBeenCalledTimes(1);
    expect(mocks.customerGroupBy).toHaveBeenCalledWith({
      by: ["industry"],
      where: { industry: { in: ["CHEM", "MED"] }, deletedAt: null },
      _count: { _all: true },
    });
  });

  it("listAll 对非可维护类目或不传 category 附 usageCount: null 且不查业务表", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CONTRACT_STATUS", code: "DRAFT", label: "草稿", sort: 0, isActive: true },
    ]);
    const readonlyRes = await listAll(OPS, { category: "CONTRACT_STATUS", includeInactive: true });
    expect(readonlyRes.list[0]).toMatchObject({ code: "DRAFT", usageCount: null });

    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d2", category: "CUSTOMER_INDUSTRY", code: "CHEM", label: "化工", sort: 0, isActive: true },
    ]);
    const allRes = await listAll(OPS, { includeInactive: true });
    expect(allRes.list[0]).toMatchObject({ code: "CHEM", usageCount: null });
    expect(mocks.customerGroupBy).not.toHaveBeenCalled();
    expect(mocks.contractGroupBy).not.toHaveBeenCalled();
    expect(mocks.employeeGroupBy).not.toHaveBeenCalled();
  });

  it("getDictUsages 返回业务跳转链接", async () => {
    mocks.dictFindUnique.mockResolvedValueOnce({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM", label: "化工" });
    const r = await getDictUsages(OPS, "d1", { page: 1, pageSize: 20 });
    expect(r.total).toBe(5);
    expect(r.list[0]).toEqual({
      id: "c1",
      title: "化工客户",
      subtitle: "客户编号 KH001",
      href: "/customers/c1",
    });
    expect(mocks.customerFindMany).toHaveBeenCalledWith({
      where: { industry: "CHEM", deletedAt: null },
      orderBy: { createdAt: "desc" },
      skip: 0,
      take: 20,
    });
  });

  it("getDictUsages 分页参数生效且未找到字典项抛 404", async () => {
    mocks.dictFindUnique.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" });
    await getDictUsages(OPS, "d1", { page: 3, pageSize: 10 });
    expect(mocks.customerFindMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 20, take: 10 }));
    expect(mocks.customerCount).toHaveBeenLastCalledWith({ where: { industry: "CHEM", deletedAt: null } });

    mocks.dictFindUnique.mockResolvedValueOnce(null);
    await expect(getDictUsages(OPS, "missing", { page: 1, pageSize: 20 })).rejects.toMatchObject({
      status: 404,
      errorCode: "NOT_FOUND",
    });
  });

  it("getDictUsages 无 binding 类目直接返回空列表", async () => {
    mocks.dictFindUnique.mockResolvedValueOnce({ id: "d1", category: "CONTRACT_STATUS", code: "DRAFT" });
    const r = await getDictUsages(OPS, "d1", { page: 1, pageSize: 20 });
    expect(r).toEqual({ total: 0, list: [] });
    expect(mocks.customerFindMany).not.toHaveBeenCalled();
    expect(mocks.contractFindMany).not.toHaveBeenCalled();
    expect(mocks.employeeFindMany).not.toHaveBeenCalled();
  });

  it("getDictUsages 合同类目映射合同标题与中文状态", async () => {
    mocks.dictFindUnique.mockResolvedValueOnce({ id: "d2", category: "SERVICE_TYPE", code: "SAFETY" });
    mocks.contractFindMany.mockResolvedValueOnce([
      { id: "ct1", contractNo: "HT-001", title: "安全评价", status: "DRAFT" },
      { id: "ct2", contractNo: "HT-002", title: "安全咨询", status: "ACTIVE" },
      { id: "ct3", contractNo: "HT-003", title: "应急演练", status: "CLOSED" },
      { id: "ct4", contractNo: "HT-004", title: "其他", status: "PAUSED" },
    ]);
    mocks.contractCount.mockResolvedValueOnce(4);
    const r = await getDictUsages(OPS, "d2", { page: 1, pageSize: 20 });
    expect(r.total).toBe(4);
    expect(r.list).toEqual([
      { id: "ct1", title: "HT-001 · 安全评价", subtitle: "合同状态 草稿", href: "/contracts/ct1" },
      { id: "ct2", title: "HT-002 · 安全咨询", subtitle: "合同状态 生效中", href: "/contracts/ct2" },
      { id: "ct3", title: "HT-003 · 应急演练", subtitle: "合同状态 已完结", href: "/contracts/ct3" },
      { id: "ct4", title: "HT-004 · 其他", subtitle: "合同状态 PAUSED", href: "/contracts/ct4" },
    ]);
    expect(mocks.contractFindMany).toHaveBeenCalledWith({
      where: { serviceType: "SAFETY", deletedAt: null },
      orderBy: { createdAt: "desc" },
      skip: 0,
      take: 20,
    });
  });

  it("getDictUsages 员工档案类目映射关联用户并过滤已删用户", async () => {
    mocks.dictFindUnique.mockResolvedValueOnce({ id: "d3", category: "CONTRACT_TYPE", code: "LABOR" });
    mocks.employeeFindMany.mockResolvedValueOnce([
      { id: "ep1", user: { id: "u1", name: "张三", employeeNo: "E001" } },
      { id: "ep2", user: null },
    ]);
    mocks.employeeCount.mockResolvedValueOnce(2);
    const r = await getDictUsages(OPS, "d3", { page: 2, pageSize: 5 });
    expect(r.total).toBe(2);
    expect(r.list).toEqual([
      { id: "u1", title: "张三", subtitle: "工号 E001", href: "/admin/users/u1" },
    ]);
    expect(mocks.employeeFindMany).toHaveBeenCalledWith({
      where: { contractType: "LABOR", deletedAt: null, user: { deletedAt: null } },
      orderBy: { createdAt: "desc" },
      skip: 5,
      take: 5,
      include: { user: { select: { id: true, name: true, employeeNo: true } } },
    });
  });

  it("batchSetDictStatus 混入只读类目 ID 时整体拒绝且不写库", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
      { id: "d2", category: "CONTRACT_STATUS", code: "DRAFT" },
    ]);
    await expect(batchSetDictStatus(OPS, ["d1", "d2"], false)).rejects.toMatchObject({ status: 400 });
    expect(mocks.txUpdateMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("batchSetDictStatus 拒绝空数组、超 200 个去重 ID、ID 缺失或跨可维护类目", async () => {
    await expect(batchSetDictStatus(OPS, [], true)).rejects.toMatchObject({
      status: 400,
      errorCode: "VALIDATION_FAILED",
    });
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
    ]);
    await expect(batchSetDictStatus(OPS, ["d1", "d1"], true)).resolves.toBeDefined();
    mocks.audit.mockClear();
    mocks.txUpdateMany.mockClear();
    mocks.dictFindMany.mockClear();

    const over200 = Array.from({ length: 201 }, (_, i) => `id-${i}`);
    await expect(batchSetDictStatus(OPS, over200, true)).rejects.toMatchObject({ status: 400 });
    expect(mocks.dictFindMany).not.toHaveBeenCalled();

    mocks.dictFindMany.mockResolvedValueOnce([{ id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" }]);
    await expect(batchSetDictStatus(OPS, ["d1", "missing"], true)).rejects.toMatchObject({ status: 400 });

    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
      { id: "d4", category: "CUSTOMER_SOURCE", code: "ONLINE" },
    ]);
    await expect(batchSetDictStatus(OPS, ["d1", "d4"], true)).rejects.toMatchObject({ status: 400 });

    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "f1", category: "FOLLOW_METHOD", code: "PHONE" },
    ]);
    await expect(batchSetDictStatus(OPS, ["f1"], false)).rejects.toMatchObject({ status: 400 });

    expect(mocks.txUpdateMany).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("batchSetDictStatus 单类目合法时事务批量更新并审计", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
      { id: "d3", category: "CUSTOMER_INDUSTRY", code: "MED" },
    ]);
    mocks.txUpdateMany.mockResolvedValueOnce({ count: 2 });
    const r = await batchSetDictStatus(OPS, ["d1", "d3", "d1"], false);
    expect(r).toEqual({ updated: 2, isActive: false });
    expect(mocks.dictFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["d1", "d3"] } },
      select: { id: true, category: true, code: true },
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["d1", "d3"] } },
      data: { isActive: false },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ dictionary: expect.objectContaining({ updateMany: mocks.txUpdateMany }) }),
      {
        actorId: OPS.id,
        action: "DICT_BATCH_DISABLE",
        entity: "Dictionary",
        entityId: "CUSTOMER_INDUSTRY",
        after: {
          category: "CUSTOMER_INDUSTRY",
          isActive: false,
          count: 2,
          ids: ["d1", "d3"],
          codes: ["CHEM", "MED"],
        },
      },
    );
  });

  it("batchSetDictStatus 启用时审计动作为 DICT_BATCH_ENABLE", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { id: "d1", category: "SERVICE_TYPE", code: "SAFETY" },
    ]);
    mocks.txUpdateMany.mockResolvedValueOnce({ count: 1 });
    const r = await batchSetDictStatus(OPS, ["d1"], true);
    expect(r).toEqual({ updated: 1, isActive: true });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "DICT_BATCH_ENABLE",
        entityId: "SERVICE_TYPE",
        after: { category: "SERVICE_TYPE", isActive: true, count: 1, ids: ["d1"], codes: ["SAFETY"] },
      }),
    );
  });

  it("路由 GET /api/dictionaries?view=summary 返回 17 项汇总", async () => {
    const res = await listDictsGET(new Request("http://localhost/api/dictionaries?view=summary"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.code).toBe(0);
    expect(json.data).toHaveLength(17);
    expect(mocks.dictGroupBy).toHaveBeenCalledTimes(1);
  });

  it("路由 GET /api/dictionaries/[id]/usages 解析分页参数并校验上限 100", async () => {
    mocks.dictFindUnique.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" });
    const defaultRes = await dictUsagesGET(
      new Request("http://localhost/api/dictionaries/d1/usages"),
      { params: Promise.resolve({ id: "d1" }) },
    );
    expect(defaultRes.status).toBe(200);
    expect(mocks.customerFindMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 0, take: 20 }));

    const pageRes = await dictUsagesGET(
      new Request("http://localhost/api/dictionaries/d1/usages?page=2&pageSize=30"),
      { params: Promise.resolve({ id: "d1" }) },
    );
    expect(pageRes.status).toBe(200);
    expect(mocks.customerFindMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 30, take: 30 }));

    const badRes = await dictUsagesGET(
      new Request("http://localhost/api/dictionaries/d1/usages?pageSize=101"),
      { params: Promise.resolve({ id: "d1" }) },
    );
    expect(badRes.status).toBe(400);
  });

  it("路由 POST /api/dictionaries/batch-status 校验 body 并执行批量启停", async () => {
    mocks.dictFindMany.mockResolvedValue([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "CHEM" },
      { id: "d3", category: "CUSTOMER_INDUSTRY", code: "MED" },
    ]);
    mocks.txUpdateMany.mockResolvedValue({ count: 2 });
    const okRes = await batchStatusPOST(
      new Request("http://localhost/api/dictionaries/batch-status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: ["d1", "d3"], isActive: false }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ code: 0, data: { updated: 2, isActive: false } });

    for (const body of [
      { ids: [], isActive: true },
      { ids: ["d1"], isActive: "false" },
      { ids: Array.from({ length: 201 }, (_, i) => `x-${i}`), isActive: true },
    ]) {
      const badRes = await batchStatusPOST(
        new Request("http://localhost/api/dictionaries/batch-status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      expect(badRes.status).toBe(400);
    }
  });
});

describe("操作日志格式化补充映射", () => {
  it("entityHref 对 Dictionary 固定返回列表页，其它实体保持详情路径", () => {
    expect(entityHref("Dictionary", "d1")).toBe("/admin/dictionaries");
    expect(entityHref("Dictionary", "CUSTOMER_INDUSTRY")).toBe("/admin/dictionaries");
    expect(entityHref("Customer", "c1")).toBe("/customers/c1");
    expect(entityHref("Contract", "ct1")).toBe("/contracts/ct1");
    expect(entityHref("UnknownEntity", "x1")).toBeNull();
  });

  it("FULL_ACTION_META 精确 action 优先命中中文标签与 tone", () => {
    const cases: Array<[string, string, string]> = [
      ["DICTIONARY_CREATE", "字典新建", "success"],
      ["DICTIONARY_UPDATE", "字典修改", "default"],
      ["DICTIONARY_DISABLE", "字典停用", "warning"],
      ["DICTIONARY_ENABLE", "字典启用", "success"],
      ["DICTIONARY_REORDER", "字典排序", "default"],
      ["DICT_BATCH_ENABLE", "批量启用", "success"],
      ["DICT_BATCH_DISABLE", "批量停用", "warning"],
      ["DICT_IMPORT", "字典导入", "success"],
      ["SYSTEM_CONFIG_UPDATE", "修改系统参数", "default"],
      ["SYSTEM_CONFIG_RESET", "恢复默认参数", "warning"],
      ["JOB_TRIGGER_MANUAL", "手动触发任务", "processing"],
      ["TRASH_RESTORE", "回收站恢复", "success"],
      ["ACCOUNT_UNLOCK", "解锁登录账号", "success"],
      ["AUDIT_LOG_ARCHIVE", "日志归档清理", "warning"],
      ["ARCHIVE_DOWNLOAD", "下载日志归档", "default"],
      ["AI_TASK_RETRY", "重试 AI 任务", "processing"],
      ["AI_TASK_DRAIN_MANUAL", "手动唤醒 AI 队列", "processing"],
      ["AI_BUDGET_WARNING", "AI 预算预警", "warning"],
    ];
    for (const [action, label, tone] of cases) {
      expect(shortActionLabel(action), `label of ${action}`).toBe(label);
      expect(shortActionTone(action), `tone of ${action}`).toBe(tone);
    }
  });

  it("未收录在 FULL_ACTION_META 的既有 action 仍走短名兜底，显示保持不变", () => {
    expect(shortActionLabel("CONTRACT_APPROVE")).toBe("通过");
    expect(shortActionTone("CONTRACT_APPROVE")).toBe("success");
    expect(shortActionLabel("INVOICE_VOID")).toBe("作废");
    expect(shortActionTone("INVOICE_VOID")).toBe("warning");
    expect(shortActionLabel("PAYMENT_CONFIRM")).toBe("确认");
    expect(shortActionLabel("CUSTOMER_SOFT_DELETE")).toBe("软删");
    expect(shortActionLabel("SYSTEM_CONFIG_UNKNOWN_ACTION")).toBe("CONFIG_UNKNOWN_ACTION");
    expect(shortActionTone("UNKNOWN_FOO")).toBe("default");
  });

  it("ENTITY_LABELS 与 FIELD_LABELS 补齐新实体与字段中文名", () => {
    expect(entityLabel("SystemConfig")).toBe("系统参数");
    expect(entityLabel("JobRun")).toBe("任务执行记录");
    expect(entityLabel("ArchiveBatch")).toBe("日志归档批次");
    expect(entityLabel("AiTask")).toBe("AI 任务");

    expect(fieldLabel("category")).toBe("字典类目");
    expect(fieldLabel("label")).toBe("名称");
    expect(fieldLabel("sort")).toBe("排序");
    expect(fieldLabel("sorts")).toBe("排序映射");
    expect(fieldLabel("value")).toBe("参数值");
    expect(fieldLabel("count")).toBe("条数");
    expect(fieldLabel("reason")).toBe("原因");
    expect(fieldLabel("isActive")).toBeTruthy();
  });
});
