import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findMany: vi.fn(async (_args?: unknown): Promise<Array<Record<string, string>>> => []),
  create: vi.fn(),
  update: vi.fn(),
  count: vi.fn(async (_args?: unknown) => 0),
  transaction: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    dictionary: {
      findUnique: mocks.findUnique,
      findMany: mocks.findMany,
      create: mocks.create,
      update: mocks.update,
      count: mocks.count,
    },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn(async () => ({})) }));

import { audit } from "@/server/audit";
import {
  requireDictManage,
  getDictLabelMap,
  listAll,
  getDict,
  createDict,
  updateDict,
  softDisableDict,
  reorder,
} from "@/server/services/admin/dictionary";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const OPS = { id: "u-ops", roleCode: "OPS" } as unknown as SessionUser;
const ADMIN = { id: "u-admin", roleCode: "ADMIN" } as unknown as SessionUser;
const auditMock = vi.mocked(audit);

describe("字典管理权限与全量 labelMap", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.findUnique.mockReset();
    mocks.findMany.mockReset();
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.count.mockReset();
    mocks.transaction.mockReset();
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
    mocks.transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({ dictionary: { update: mocks.update } }),
    );
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it("SYSTEM_CONFIG 与旧 DICTIONARY 权限均可通过，EXPORT 只认 SYSTEM_CONFIG.EXPORT", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.UPDATE] }]);
    await expect(requireDictManage(OPS, ACTION.UPDATE)).resolves.toBeUndefined();
    await expect(requireDictManage(OPS, ACTION.CREATE)).rejects.toMatchObject({ status: 403 });
    await expect(requireDictManage(OPS, ACTION.EXPORT)).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.UPDATE] }]);
    await expect(requireDictManage(OPS, ACTION.UPDATE)).resolves.toBeUndefined();
    await expect(requireDictManage(OPS, ACTION.CREATE)).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.EXPORT] }]);
    await expect(requireDictManage(OPS, ACTION.EXPORT)).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.EXPORT] }]);
    await expect(requireDictManage(OPS, ACTION.EXPORT)).resolves.toBeUndefined();
  });

  it("softDisableDict 卡 DELETE 权限且 archived 类目拒写", async () => {
    mocks.findUnique.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "A", label: "化工", isActive: true, sort: 1 });
    mocks.update.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", isActive: false });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.UPDATE] }]);
    await expect(softDisableDict(OPS, "d1")).rejects.toMatchObject({ status: 403 });
    expect(mocks.update).not.toHaveBeenCalled();

    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.DELETE] }]);
    await expect(softDisableDict(OPS, "d1")).resolves.toMatchObject({ isActive: false });
    expect(auditMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "DICTIONARY_DISABLE",
        after: { category: "CUSTOMER_INDUSTRY", isActive: false },
      }),
    );

    mocks.findUnique.mockResolvedValue({ id: "f1", category: "FOLLOW_METHOD", isActive: true, label: "拜访" });
    await expect(createDict(ADMIN, { category: "FOLLOW_METHOD", code: "NEW1", label: "新方式" })).rejects.toMatchObject({ status: 403 });
    await expect(updateDict(ADMIN, "f1", { label: "改名" })).rejects.toMatchObject({ status: 403 });
    await expect(softDisableDict(ADMIN, "f1")).rejects.toMatchObject({ status: 403 });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledTimes(1);
  });

  it("updateDict 走 UPDATE 权限且审计 after 带 category", async () => {
    mocks.findUnique.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", code: "A", label: "化工", isActive: true, sort: 1 });
    mocks.update.mockResolvedValue({ id: "d1", category: "CUSTOMER_INDUSTRY", label: "化工新材料", isActive: true, sort: 1 });

    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }]);
    await expect(updateDict(OPS, "d1", { label: "化工新材料" })).rejects.toMatchObject({ status: 403 });

    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.UPDATE] }]);
    await expect(updateDict(OPS, "d1", { label: "化工新材料" })).resolves.toMatchObject({ label: "化工新材料" });
    expect(auditMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "DICTIONARY_UPDATE",
        after: expect.objectContaining({ category: "CUSTOMER_INDUSTRY" }),
      }),
    );
  });

  it("listAll / getDict 走 READ 权限，reorder 走 UPDATE 权限且审计带 category", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.UPDATE] }]);
    mocks.findMany.mockResolvedValueOnce([{ id: "d1", category: "CUSTOMER_INDUSTRY" }]);
    await expect(listAll(OPS, {})).resolves.toMatchObject({ total: 0 });
    mocks.findUnique.mockResolvedValueOnce({ id: "d1", category: "CUSTOMER_INDUSTRY" });
    await expect(getDict(OPS, "d1")).resolves.toMatchObject({ id: "d1" });

    mocks.findMany.mockResolvedValueOnce([{ category: "CUSTOMER_INDUSTRY" }]);
    mocks.update.mockResolvedValue({ id: "d1" });
    await expect(reorder(OPS, [{ id: "d1", sort: 2 }])).resolves.toEqual({ ok: true, count: 1 });
    expect(auditMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "DICTIONARY_REORDER",
        after: { count: 1, category: "CUSTOMER_INDUSTRY" },
      }),
    );

    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.READ] }]);
    await expect(reorder(OPS, [{ id: "d1", sort: 3 }])).rejects.toMatchObject({ status: 403 });
  });

  it("getDictLabelMap 不过滤 isActive", async () => {
    mocks.findMany.mockResolvedValueOnce([{ code: "SAFETY", label: "安全咨询新名" }, { code: "OLD_OFF", label: "已停用项" }]);
    const map = await getDictLabelMap(OPS, "SERVICE_TYPE");
    expect(map).toEqual({ SAFETY: "安全咨询新名", OLD_OFF: "已停用项" });
    expect(mocks.findMany.mock.calls.at(-1)?.[0]).toEqual({
      where: { category: "SERVICE_TYPE" },
      select: { code: true, label: true },
      orderBy: [{ sort: "asc" }, { code: "asc" }],
    });
  });
});
