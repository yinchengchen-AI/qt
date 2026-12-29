import { describe, it, expect, vi, beforeEach } from "vitest";
import type { JobRun } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import { _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";

const mocks = vi.hoisted(() => ({
  jobRunFindMany: vi.fn(),
  jobRunCount: vi.fn(),
  userFindMany: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    jobRun: { findMany: mocks.jobRunFindMany, count: mocks.jobRunCount },
    user: { findMany: mocks.userFindMany },
  },
}));
vi.mock("@/server/jobs/registry", () => ({ JOB_DEFINITIONS: [], getJobDefinition: vi.fn() }));
vi.mock("@/server/audit", () => ({ audit: vi.fn() }));

import { listJobRuns } from "@/server/services/system/jobs";

function actor(roleCode: SessionUser["roleCode"]): SessionUser {
  return { id: "u0", employeeNo: "u0", name: "u0", email: "u0@x.com", roleCode, permissions: [] };
}

function row(overrides: Partial<JobRun> = {}): JobRun {
  return {
    id: "jr-1",
    jobName: "contract-expiring",
    batchId: "batch-1",
    triggerType: "MANUAL",
    triggeredById: "u1",
    status: "SUCCESS",
    startedAt: new Date("2026-12-29T01:02:03.000Z"),
    finishedAt: new Date("2026-12-29T01:02:04.000Z"),
    durationMs: 1000,
    scanned: 5,
    created: 1,
    updated: 0,
    summary: null,
    errorMessage: null,
    ...overrides,
  };
}

describe("listJobRuns", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.jobRunFindMany.mockResolvedValue([]);
    mocks.jobRunCount.mockResolvedValue(0);
    mocks.userFindMany.mockResolvedValue([]);
  });

  it("无 SYSTEM_OPS.READ 权限拒绝 403", async () => {
    await expect(listJobRuns(actor("SALES"), { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });
    expect(mocks.jobRunFindMany).not.toHaveBeenCalled();
  });

  it("按条件组合 where、分页排序，行时间转 ISO 并批量解析 triggeredByName", async () => {
    mocks.jobRunFindMany.mockResolvedValue([
      row({ id: "jr-1", triggeredById: "u1", triggerType: "MANUAL" }),
      row({ id: "jr-2", triggeredById: null, triggerType: "CRON" }),
      row({ id: "jr-3", triggeredById: "u-missing", triggerType: "MANUAL", finishedAt: null }),
    ]);
    mocks.jobRunCount.mockResolvedValue(45);
    mocks.userFindMany.mockResolvedValue([{ id: "u1", name: "张三" }]);

    const from = new Date("2026-12-01T00:00:00.000Z");
    const to = new Date("2026-12-31T23:59:59.000Z");
    const res = await listJobRuns(actor("ADMIN"), {
      page: 2,
      pageSize: 20,
      jobName: "contract-expiring",
      status: "SUCCESS",
      triggerType: "MANUAL",
      batchId: "batch-1",
      from,
      to,
    });

    const expectedWhere = {
      jobName: "contract-expiring",
      status: "SUCCESS",
      triggerType: "MANUAL",
      batchId: "batch-1",
      startedAt: { gte: from, lte: to },
    };
    expect(mocks.jobRunFindMany).toHaveBeenCalledWith({
      where: expectedWhere,
      orderBy: [{ startedAt: "desc" }],
      skip: 20,
      take: 20,
    });
    expect(mocks.jobRunCount).toHaveBeenCalledWith({ where: expectedWhere });
    expect(mocks.userFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["u1", "u-missing"] } },
      select: { id: true, name: true },
    });

    expect(res.total).toBe(45);
    expect(res.page).toBe(2);
    expect(res.pageSize).toBe(20);
    expect(res.list).toHaveLength(3);
    expect(res.list[0]).toMatchObject({
      id: "jr-1",
      startedAt: "2026-12-29T01:02:03.000Z",
      finishedAt: "2026-12-29T01:02:04.000Z",
      triggeredByName: "张三",
    });
    expect(res.list[1]?.triggeredByName).toBeNull();
    expect(res.list[2]).toMatchObject({ finishedAt: null, triggeredByName: null });
  });

  it("无过滤条件时不带多余 where 键，且无触发人时不查 User 表", async () => {
    mocks.jobRunFindMany.mockResolvedValue([row({ triggeredById: null })]);
    await listJobRuns(actor("ADMIN"), { page: 1, pageSize: 10 });
    expect(mocks.jobRunFindMany).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ startedAt: "desc" }],
      skip: 0,
      take: 10,
    });
    expect(mocks.userFindMany).not.toHaveBeenCalled();
  });
});
