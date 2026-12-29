import { describe, it, expect, vi, beforeEach } from "vitest";

type ReadArgs = {
  where?: Record<string, unknown>;
  select?: { releaseId?: boolean; userId?: boolean; readAt?: boolean };
};

type WhereClause = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  releaseFindMany: vi.fn(),
  releaseFindFirst: vi.fn(),
  releaseCount: vi.fn(),
  readFindMany: vi.fn(),
  userFindMany: vi.fn(),
  userCount: vi.fn(),
  createMany: vi.fn(),
  audit: vi.fn(),
  requireSession: vi.fn()
}));

vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/auth/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    appRelease: {
      findMany: mocks.releaseFindMany,
      findFirst: mocks.releaseFindFirst,
      count: mocks.releaseCount
    },
    appReleaseRead: {
      findMany: mocks.readFindMany,
      createMany: mocks.createMany,
      count: vi.fn(async () => 1),
      upsert: vi.fn()
    },
    user: { findMany: mocks.userFindMany, count: mocks.userCount },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops))
  }
}));

import {
  markAllReleasesRead,
  getReleaseReadStats,
  listReleases
} from "@/server/services/app-release";
import { GET as listReleasesGet } from "@/app/api/app-releases/route";
import { POST as markAllReleasesReadPost } from "@/app/api/app-releases/read-all/route";
import { GET as getReleaseReadStatsGet } from "@/app/api/app-releases/[id]/read-stats/route";
import { _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "u-admin", roleCode: "ADMIN" } as unknown as SessionUser;
const SALES = { id: "u-sales", roleCode: "SALES" } as unknown as SessionUser;

const defaultReleaseFindMany = async () => [{ id: "r1" }, { id: "r2" }];
const defaultReleaseFindFirst = async () => ({ id: "r1" });
const defaultReleaseCount = async () => 2;
// markAllReleasesRead 查 select: { releaseId: true }，getReleaseReadStats 查 select: { userId, readAt }
const defaultReadFindMany = async (args?: ReadArgs) => {
  const s = args?.select;
  if (s?.releaseId && !s.userId && !s.readAt) {
    return [{ releaseId: "r1" }];
  }
  return [{ userId: "u1", readAt: new Date("2026-12-29T01:00:00Z") }];
};
const twoUsers = [
  { id: "u1", name: "张三", employeeNo: "E001", role: { name: "管理员" } },
  { id: "u2", name: "李四", employeeNo: "E002", role: { name: "销售" } }
];
const defaultUserFindMany = async () => twoUsers;
const defaultUserCount = async () => 2;
const defaultCreateMany = async (args: { data: unknown[] }) => ({ count: args.data.length });

function lastReleaseWhere(): { AND?: WhereClause[] } {
  const call = mocks.releaseFindMany.mock.calls.at(-1)?.[0] as { where: { AND?: WhereClause[] } } | undefined;
  return call?.where ?? {};
}

beforeEach(() => {
  _resetRuntimePermissionsForTests();
  mocks.releaseFindMany.mockReset().mockImplementation(defaultReleaseFindMany);
  mocks.releaseFindFirst.mockReset().mockImplementation(defaultReleaseFindFirst);
  mocks.releaseCount.mockReset().mockImplementation(defaultReleaseCount);
  mocks.readFindMany.mockReset().mockImplementation(defaultReadFindMany);
  mocks.userFindMany.mockReset().mockImplementation(defaultUserFindMany);
  mocks.userCount.mockReset().mockImplementation(defaultUserCount);
  mocks.createMany.mockReset().mockImplementation(defaultCreateMany);
  mocks.audit.mockReset();
  mocks.requireSession.mockReset().mockResolvedValue(ADMIN);
});

describe("listReleases 筛选", () => {
  it("keyword 匹配 title/summary/version 且 importantOnly=true 时过滤 important", async () => {
    const r = await listReleases(SALES, { page: 1, pageSize: 20, keyword: "0.30", importantOnly: true });
    expect(r).toMatchObject({ total: 2, page: 1, pageSize: 20 });
    const where = lastReleaseWhere();
    expect(where.AND).toContainEqual({ deletedAt: null });
    expect(where.AND).toContainEqual({ important: true });
    const orClause = where.AND?.find((c) => Array.isArray(c.OR)) as { OR: unknown[] } | undefined;
    expect(orClause?.OR).toEqual([
      { title: { contains: "0.30", mode: "insensitive" } },
      { summary: { contains: "0.30", mode: "insensitive" } },
      { version: { contains: "0.30", mode: "insensitive" } }
    ]);
    expect(mocks.releaseCount).toHaveBeenCalledWith({
      where: mocks.releaseFindMany.mock.calls[0]?.[0]?.where
    });
  });

  it("importantOnly 为 false 或 undefined 时不加 important 限制", async () => {
    for (const importantOnly of [false, undefined]) {
      mocks.releaseFindMany.mockClear();
      const r = await listReleases(SALES, { page: 2, pageSize: 5, keyword: "0.30", importantOnly });
      expect(r).toMatchObject({ total: 2, page: 2, pageSize: 5 });
      const where = lastReleaseWhere();
      expect(where.AND).toContainEqual({ deletedAt: null });
      expect(where.AND?.some((c) => "important" in c)).toBe(false);
    }
  });
});

describe("markAllReleasesRead 全部已读", () => {
  it("只插入未读差集且 skipDuplicates，不改动已有已读记录（SALES 可用）", async () => {
    const r = await markAllReleasesRead(SALES);
    expect(r).toEqual({ markedCount: 1 });
    expect(mocks.releaseFindMany).toHaveBeenCalledWith({
      where: { deletedAt: null },
      select: { id: true }
    });
    expect(mocks.readFindMany).toHaveBeenCalledWith({
      where: { userId: SALES.id },
      select: { releaseId: true }
    });
    expect(mocks.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.createMany).toHaveBeenCalledWith({
      data: [{ userId: SALES.id, releaseId: "r2" }],
      skipDuplicates: true
    });
  });

  it("全部已读时差集为空，返回 markedCount=0 且不调用 createMany", async () => {
    mocks.readFindMany.mockImplementation(async (args?: ReadArgs) => {
      const s = args?.select;
      if (s?.releaseId && !s.userId && !s.readAt) {
        return [{ releaseId: "r1" }, { releaseId: "r2" }];
      }
      return [];
    });
    const r = await markAllReleasesRead(ADMIN);
    expect(r).toEqual({ markedCount: 0 });
    expect(mocks.createMany).not.toHaveBeenCalled();
  });
});

describe("getReleaseReadStats 阅读统计", () => {
  it("ADMIN 查看阅读统计：正确组装 readers/nonReaders、ISO readAt 与应读用户筛选", async () => {
    const stats = await getReleaseReadStats(ADMIN, "r1");
    expect(stats).toEqual({
      totalUsers: 2,
      readCount: 1,
      unreadCount: 1,
      readRate: 50,
      readers: [
        { id: "u1", name: "张三", employeeNo: "E001", readAt: "2026-12-29T01:00:00.000Z" }
      ],
      nonReaders: [
        { id: "u2", name: "李四", employeeNo: "E002", roleName: "销售" }
      ]
    });
    const userWhere = { status: "ACTIVE", deletedAt: null, isSystem: false };
    expect(mocks.userCount).toHaveBeenCalledWith({ where: userWhere });
    expect(mocks.userFindMany).toHaveBeenCalledWith({
      where: userWhere,
      select: { id: true, name: true, employeeNo: true, role: { select: { name: true } } },
      orderBy: { employeeNo: "asc" }
    });
    expect(mocks.readFindMany).toHaveBeenCalledWith({
      where: { releaseId: "r1" },
      select: { userId: true, readAt: true }
    });
    expect(mocks.releaseFindFirst).toHaveBeenCalledWith({
      where: { id: "r1", deletedAt: null },
      select: { id: true }
    });
  });

  it("readRate 四舍五入到 1 位小数，totalUsers 为 0 时返回 0", async () => {
    mocks.userCount.mockImplementation(async () => 3);
    mocks.userFindMany.mockImplementation(async () => [
      ...twoUsers,
      { id: "u3", name: "王五", employeeNo: "E003", role: { name: "财务" } }
    ]);
    mocks.readFindMany.mockImplementation(async (args?: ReadArgs) => {
      const s = args?.select;
      if (s?.releaseId && !s.userId && !s.readAt) return [{ releaseId: "r1" }];
      return [
        { userId: "u1", readAt: new Date("2026-12-29T01:00:00Z") },
        { userId: "u2", readAt: new Date("2026-12-29T02:00:00Z") }
      ];
    });
    const s1 = await getReleaseReadStats(ADMIN, "r1");
    expect(s1).toMatchObject({ totalUsers: 3, readCount: 2, unreadCount: 1, readRate: 66.7 });

    mocks.userCount.mockImplementation(async () => 0);
    mocks.userFindMany.mockImplementation(async () => []);
    const s0 = await getReleaseReadStats(ADMIN, "r1");
    expect(s0).toEqual({
      totalUsers: 0,
      readCount: 0,
      unreadCount: 0,
      readRate: 0,
      readers: [],
      nonReaders: []
    });
  });

  it("SALES 无 APP_RELEASE.UPDATE 权限时抛 403 且不查库", async () => {
    await expect(getReleaseReadStats(SALES, "r1")).rejects.toMatchObject({
      status: 403,
      errorCode: ERROR_CODES.FORBIDDEN
    });
    expect(mocks.releaseFindFirst).not.toHaveBeenCalled();
    expect(mocks.userCount).not.toHaveBeenCalled();
    expect(mocks.userFindMany).not.toHaveBeenCalled();
    expect(mocks.readFindMany).not.toHaveBeenCalled();
  });

  it("版本不存在（或已软删）时抛 404 NOT_FOUND", async () => {
    mocks.releaseFindFirst.mockImplementation(async () => null);
    await expect(getReleaseReadStats(ADMIN, "missing")).rejects.toMatchObject({
      status: 404,
      errorCode: ERROR_CODES.NOT_FOUND
    });
    expect(mocks.userCount).not.toHaveBeenCalled();
  });
});

describe("更新日志 API 薄路由", () => {
  it("GET /api/app-releases 解析 importantOnly 字符串为布尔并校验非法值", async () => {
    const resTrue = await listReleasesGet(
      new Request("http://localhost/api/app-releases?page=1&pageSize=10&importantOnly=true")
    );
    expect(resTrue.status).toBe(200);
    const bodyTrue = (await resTrue.json()) as { code: number; data: { total: number } };
    expect(bodyTrue.code).toBe(0);
    expect(bodyTrue.data.total).toBe(2);
    expect(lastReleaseWhere().AND).toContainEqual({ important: true });

    const resFalse = await listReleasesGet(
      new Request("http://localhost/api/app-releases?page=1&pageSize=10&importantOnly=false")
    );
    expect(resFalse.status).toBe(200);
    expect(lastReleaseWhere().AND?.some((c) => "important" in c)).toBe(false);

    const resInvalid = await listReleasesGet(
      new Request("http://localhost/api/app-releases?importantOnly=yes")
    );
    expect(resInvalid.status).toBe(400);
  });

  it("POST /api/app-releases/read-all 返回 markAllReleasesRead 结果", async () => {
    mocks.requireSession.mockResolvedValue(SALES);
    const res = await markAllReleasesReadPost(
      new Request("http://localhost/api/app-releases/read-all", { method: "POST" })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, data: { markedCount: 1 } });
    expect(mocks.createMany).toHaveBeenCalledWith({
      data: [{ userId: SALES.id, releaseId: "r2" }],
      skipDuplicates: true
    });
  });

  it("GET /api/app-releases/[id]/read-stats await params 并返回统计，非 ADMIN 返回 403", async () => {
    const res = await getReleaseReadStatsGet(
      new Request("http://localhost/api/app-releases/r1/read-stats"),
      { params: Promise.resolve({ id: "r1" }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { readRate: number; readCount: number } };
    expect(body.code).toBe(0);
    expect(body.data.readRate).toBe(50);
    expect(body.data.readCount).toBe(1);

    mocks.requireSession.mockResolvedValue(SALES);
    const denied = await getReleaseReadStatsGet(
      new Request("http://localhost/api/app-releases/r1/read-stats"),
      { params: Promise.resolve({ id: "r1" }) }
    );
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as { errorCode: string };
    expect(deniedBody.errorCode).toBe(ERROR_CODES.FORBIDDEN);
  });
});
