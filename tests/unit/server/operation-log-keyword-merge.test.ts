import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { ACTION, RESOURCE, _resetRuntimePermissionsForTests, setRuntimePermissions } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const prismaMock = vi.hoisted(() => ({
  operationLog: { findMany: vi.fn(), count: vi.fn() },
  contract: { findMany: vi.fn() },
  customer: { findMany: vi.fn() },
  invoice: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
}));

vi.mock("@/server/db/prisma", () => ({ prisma: prismaMock }));

import { listOperationLogs } from "@/server/services/admin/operation-log";

const user: SessionUser = {
  id: "ops-1",
  employeeNo: "OPS001",
  name: "Ops",
  email: "ops@example.com",
  roleCode: "OPS",
  permissions: [],
};

type FindManyArgs = { where?: Prisma.OperationLogWhereInput };

function capturedWhere(): Prisma.OperationLogWhereInput {
  const findManyWhere = (prismaMock.operationLog.findMany.mock.calls[0]?.[0] as FindManyArgs | undefined)?.where;
  const countWhere = (prismaMock.operationLog.count.mock.calls[0]?.[0] as FindManyArgs | undefined)?.where;
  expect(findManyWhere).toBeDefined();
  expect(countWhere).toEqual(findManyWhere);
  return findManyWhere!;
}

describe("listOperationLogs keyword 可读名合并", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    setRuntimePermissions("OPS", [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    vi.clearAllMocks();
    prismaMock.operationLog.findMany.mockResolvedValue([]);
    prismaMock.operationLog.count.mockResolvedValue(3);
    prismaMock.contract.findMany.mockResolvedValue([{ id: "contract-match-1" }]);
    prismaMock.customer.findMany.mockResolvedValue([{ id: "customer-match-1" }]);
    prismaMock.invoice.findMany.mockResolvedValue([]);
    prismaMock.payment.findMany.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it("把可读名 extra 并入 AND 内 keyword 的 OR，保留 entity/preset 条件且无顶层 OR", async () => {
    const result = await listOperationLogs(user, {
      page: 1,
      pageSize: 20,
      keyword: "HT-001",
      entity: "Dictionary",
      preset: "failure",
    });

    expect(result).toEqual({ list: [], total: 3, page: 1, pageSize: 20 });
    expect(prismaMock.operationLog.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.operationLog.count).toHaveBeenCalledTimes(1);

    const where = capturedWhere();
    expect(where).not.toHaveProperty("OR");
    expect(where.OR).toBeUndefined();
    expect(Array.isArray(where.AND)).toBe(true);
    expect(where.AND).toEqual(expect.arrayContaining([
      { entity: "Dictionary" },
      { status: "FAILURE" },
    ]));

    const orItems = (where.AND as Prisma.OperationLogWhereInput[]).filter((item) => Array.isArray(item.OR));
    expect(orItems).toHaveLength(1);
    expect(orItems[0]?.OR).toHaveLength(7);
    expect(orItems[0]?.OR).toEqual(expect.arrayContaining([
      { entityId: { contains: "HT-001", mode: "insensitive" } },
      { path: { contains: "HT-001", mode: "insensitive" } },
      { requestId: { contains: "HT-001", mode: "insensitive" } },
      { errorMessage: { contains: "HT-001", mode: "insensitive" } },
      { ip: { contains: "HT-001", mode: "insensitive" } },
      { entity: "Contract", entityId: { in: ["contract-match-1"] } },
      { entity: "Customer", entityId: { in: ["customer-match-1"] } },
    ]));
  });

  it("无可读名命中时不改动 keyword OR，也不产生顶层 OR", async () => {
    prismaMock.contract.findMany.mockResolvedValue([]);
    prismaMock.customer.findMany.mockResolvedValue([]);

    await listOperationLogs(user, { page: 2, pageSize: 10, keyword: "不存在的关键字", preset: "auth" });

    const where = capturedWhere();
    expect(where).not.toHaveProperty("OR");
    expect(where.AND).toEqual([
      { entity: "Auth" },
      {
        OR: [
          { entityId: { contains: "不存在的关键字", mode: "insensitive" } },
          { path: { contains: "不存在的关键字", mode: "insensitive" } },
          { requestId: { contains: "不存在的关键字", mode: "insensitive" } },
          { errorMessage: { contains: "不存在的关键字", mode: "insensitive" } },
          { ip: { contains: "不存在的关键字", mode: "insensitive" } },
        ],
      },
    ]);
    expect(prismaMock.operationLog.findMany.mock.calls[0]?.[0]).toMatchObject({ skip: 10, take: 10 });
  });
});
