// 回收站 (trash) — service 层 SYSTEM_DATA 权限守护回归测试
//
// 覆盖:
//   - 默认无 SYSTEM_DATA 权限的 SALES / OPS 调用 getTrashList / restoreRecord 应 403
//   - ADMIN (默认拥有 SYSTEM_DATA 权限) 可正常通过入口并返回分页结构
//   - 非 ADMIN 角色只要被授予 SYSTEM_DATA.READ 也可调用 getTrashList (无 roleCode 硬编码)
//
// 旧版用 roleCode === "ADMIN" 硬编码守门, Plan 04 改为 SYSTEM_DATA.READ / UPDATE 权限矩阵判断.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { getTrashList, restoreRecord } from "@/server/services/admin/trash";
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION
} from "@/lib/shared/permissions";

let dbReachable = false;
let adminUser: SessionUser | null = null;
let salesUser: SessionUser | null = null;
let opsUser: SessionUser | null = null;

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const [adminRow, salesRow, opsRow] = await Promise.all([
    prisma.user.findFirst({ where: { role: { code: "ADMIN" }, deletedAt: null }, select: { id: true } }),
    prisma.user.findFirst({ where: { role: { code: "SALES" }, deletedAt: null, isSystem: false }, select: { id: true } }),
    prisma.user.findFirst({ where: { role: { code: "OPS" }, deletedAt: null, isSystem: false }, select: { id: true } })
  ]);
  if (!adminRow) return;
  adminUser = { id: adminRow.id, employeeNo: "x", name: "x", email: "x@x", roleCode: "ADMIN", permissions: [] };
  if (salesRow) salesUser = { id: salesRow.id, employeeNo: "x", name: "x", email: "x@x", roleCode: "SALES", permissions: [] };
  if (opsRow) opsUser = { id: opsRow.id, employeeNo: "x", name: "x", email: "x@x", roleCode: "OPS", permissions: [] };
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser || !salesUser || !opsUser) return;
  await fn();
};

describe("trash service — SYSTEM_DATA 权限守门", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it("SALES 调用 getTrashList -> 403", guard(async () => {
    await expect(getTrashList(salesUser!)).rejects.toMatchObject({ status: 403 });
  }));

  it("OPS 调用 getTrashList -> 403", guard(async () => {
    await expect(getTrashList(opsUser!)).rejects.toMatchObject({ status: 403 });
  }));

  it("SALES 调用 restoreRecord (任意实体) -> 403", guard(async () => {
    await expect(restoreRecord(salesUser!, "Customer", "no-such-id")).rejects.toMatchObject({ status: 403 });
  }));

  it("OPS 调用 restoreRecord (任意实体) -> 403", guard(async () => {
    await expect(restoreRecord(opsUser!, "Customer", "no-such-id")).rejects.toMatchObject({ status: 403 });
  }));

  it("ADMIN 调用 getTrashList 返回分页结构 list/total/counts", guard(async () => {
    const r = await getTrashList(adminUser!);
    expect(Array.isArray(r.list)).toBe(true);
    expect(r.total).toBeGreaterThanOrEqual(0);
    expect(r.page).toBe(1);
    expect(r.pageSize).toBe(20);
    expect(Object.keys(r.counts).sort()).toEqual(["Announcement", "Attachment", "Contract", "Customer"]);
  }));

  it("非 ADMIN (OPS) 拥有 SYSTEM_DATA.READ 时 getTrashList 放行 (无 roleCode 硬编码)", guard(async () => {
    try {
      setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] }]);
      const r = await getTrashList(opsUser!);
      expect(Array.isArray(r.list)).toBe(true);
      expect(r.total).toBeGreaterThanOrEqual(0);
      expect(Object.keys(r.counts).sort()).toEqual(["Announcement", "Attachment", "Contract", "Customer"]);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  }));

  afterAll(async () => {
    _resetRuntimePermissionsForTests();
    await prisma.$disconnect();
  });
});
