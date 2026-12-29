import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { JobRun } from "@prisma/client";
import {
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
  RESOURCE,
  ACTION,
} from "@/lib/shared/permissions";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  userFindMany: vi.fn(),
  audit: vi.fn(),
  runAllJobs: vi.fn(),
  sessionUser: null as unknown,
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    jobRun: {
      findMany: mocks.findMany,
      count: mocks.count,
      findFirst: mocks.findFirst,
      create: mocks.create,
      update: mocks.update,
      updateMany: mocks.updateMany,
    },
    user: { findMany: mocks.userFindMany },
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/jobs/runner", () => ({ runAllJobs: mocks.runAllJobs }));
vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => {
    if (!mocks.sessionUser) {
      throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
    }
    return mocks.sessionUser;
  }),
}));

import { JOB_DEFINITIONS } from "@/server/jobs/registry";
import {
  listJobsOverview,
  runJobFromOverview,
} from "@/server/services/system/jobs";
import { GET as jobsGET } from "@/app/api/system/jobs/route";
import { POST as jobRunPOST } from "@/app/api/system/jobs/run/route";
import { GET as jobRunsGET } from "@/app/api/system/job-runs/route";

function actor(roleCode: SessionUser["roleCode"], id = "u-admin"): SessionUser {
  return { id, employeeNo: id, name: id, email: `${id}@x.com`, roleCode, permissions: [] };
}

function makeRun(overrides: Partial<JobRun> = {}): JobRun {
  return {
    id: "jr-1",
    jobName: "contract-expiring",
    batchId: null,
    triggerType: "MANUAL",
    triggeredById: "u-admin",
    status: "SUCCESS",
    startedAt: new Date("2026-12-29T10:00:00.000Z"),
    finishedAt: new Date("2026-12-29T10:00:05.000Z"),
    durationMs: 5000,
    scanned: 10,
    created: 2,
    updated: 1,
    summary: { sent: 2 },
    errorMessage: null,
    ...overrides,
  };
}

const originalDefs = JOB_DEFINITIONS.map((d) => ({
  def: d,
  manualEnabled: d.manualEnabled,
  minIntervalHours: d.minIntervalHours,
  run: d.run,
}));

describe("系统任务概览与手动执行 service", () => {
  let lastCreated: JobRun;

  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.sessionUser = null;
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
    mocks.findFirst.mockResolvedValue(null);
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.userFindMany.mockResolvedValue([]);
    mocks.audit.mockResolvedValue({});
    mocks.runAllJobs.mockResolvedValue([
      { job: "contract-expiring", created: 1, scanned: 3, durationMs: 8 },
    ]);
    mocks.create.mockImplementation(async (args: { data: Partial<JobRun> }) => {
      lastCreated = makeRun({ ...args.data, id: "jr-new" });
      return lastCreated;
    });
    mocks.update.mockImplementation(
      async (args: { where: { id: string }; data: Partial<JobRun> }) => ({
        ...lastCreated,
        ...args.data,
        id: args.where.id,
      })
    );
  });

  afterEach(() => {
    for (const snap of originalDefs) {
      snap.def.manualEnabled = snap.manualEnabled;
      if (snap.minIntervalHours === undefined) delete snap.def.minIntervalHours;
      else snap.def.minIntervalHours = snap.minIntervalHours;
      snap.def.run = snap.run;
    }
  });

  it("SALES 无 SYSTEM_OPS 拒绝 403 且不查库；READ 权限可查看概览", async () => {
    await expect(listJobsOverview(actor("SALES"))).rejects.toMatchObject({
      status: 403,
      errorCode: ERROR_CODES.FORBIDDEN,
    });
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();

    setRuntimePermissions("SALES", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }]);
    const list = await listJobsOverview(actor("SALES"));
    expect(list.length).toBeGreaterThanOrEqual(14);
  });

  it("ADMIN 按注册表顺序返回完整元数据，minIntervalHours 无值显式为 null 且 JSON 序列化不丢字段", async () => {
    const list = await listJobsOverview(actor("ADMIN"));
    expect(list.map((j) => j.code)).toEqual(JOB_DEFINITIONS.map((j) => j.code));
    expect(list.length).toBe(JOB_DEFINITIONS.length);

    const first = list[0]!;
    expect(Object.prototype.hasOwnProperty.call(first, "minIntervalHours")).toBe(true);
    expect(first.minIntervalHours).toBeNull();
    expect(first).toMatchObject({
      code: JOB_DEFINITIONS[0]!.code,
      name: JOB_DEFINITIONS[0]!.name,
      description: JOB_DEFINITIONS[0]!.description,
      scheduleText: JOB_DEFINITIONS[0]!.scheduleText,
      timeoutMs: JOB_DEFINITIONS[0]!.timeoutMs,
      manualEnabled: true,
      running: false,
      lastRun: null,
      nextEligibleAt: null,
    });

    const aiMaint = list.find((j) => j.code === "ai-maintenance")!;
    expect(aiMaint.minIntervalHours).toBe(24);

    const serialized = JSON.parse(JSON.stringify(list)) as Array<Record<string, unknown>>;
    for (const row of serialized) {
      expect(Object.prototype.hasOwnProperty.call(row, "minIntervalHours")).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(row, "nextEligibleAt")).toBe(true);
    }
  });

  it("先逐任务回收超时 RUNNING，再一次 findMany 拉候选并内存分组 lastRun/running", async () => {
    const runningStart = new Date(Date.now() - 60_000);
    mocks.findMany.mockResolvedValue([
      makeRun({
        id: "jr-running",
        jobName: "contract-expiring",
        status: "RUNNING",
        startedAt: runningStart,
        finishedAt: null,
        durationMs: null,
        summary: null,
      }),
      makeRun({
        id: "jr-old-success",
        jobName: "contract-expiring",
        status: "SUCCESS",
        startedAt: new Date(Date.now() - 3600_000),
      }),
    ]);

    const list = await listJobsOverview(actor("ADMIN"));

    expect(mocks.updateMany).toHaveBeenCalledTimes(JOB_DEFINITIONS.length);
    for (const job of JOB_DEFINITIONS) {
      expect(mocks.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            jobName: job.code,
            status: "RUNNING",
            startedAt: { lt: expect.any(Date) },
          }),
          data: expect.objectContaining({ status: "TIMEOUT", finishedAt: expect.any(Date) }),
        })
      );
    }
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    const queryArgs = mocks.findMany.mock.calls[0]![0] as {
      where: { jobName: { in: string[] } };
      orderBy: unknown;
      take: number;
    };
    expect(queryArgs.where).toEqual({ jobName: { in: JOB_DEFINITIONS.map((j) => j.code) } });
    expect(queryArgs.orderBy).toEqual({ startedAt: "desc" });
    expect(queryArgs.take).toBeGreaterThanOrEqual(500);
    expect(mocks.findFirst).not.toHaveBeenCalled();

    const item = list.find((j) => j.code === "contract-expiring")!;
    expect(item.running).toBe(true);
    expect(item.lastRun).toEqual({
      id: "jr-running",
      status: "RUNNING",
      startedAt: runningStart.toISOString(),
      finishedAt: null,
      durationMs: null,
      created: 2,
      scanned: 10,
      updated: 1,
      errorMessage: null,
      summary: null,
    });
    expect(item.nextEligibleAt).toBeNull();
  });

  it("nextEligibleAt 用最近一次 SUCCESS/PARTIAL 的 finishedAt + minIntervalHours 计算（忽略 FAILED）", async () => {
    const partialFinished = new Date(Date.now() - 3600_000);
    mocks.findMany.mockResolvedValue([
      makeRun({
        id: "jr-failed",
        jobName: "ai-maintenance",
        status: "FAILED",
        startedAt: new Date(Date.now() - 20 * 60_000),
        finishedAt: new Date(Date.now() - 19 * 60_000),
        errorMessage: "boom",
      }),
      makeRun({
        id: "jr-partial",
        jobName: "ai-maintenance",
        status: "PARTIAL",
        startedAt: new Date(partialFinished.getTime() - 5000),
        finishedAt: partialFinished,
      }),
    ]);

    const list = await listJobsOverview(actor("ADMIN"));
    const item = list.find((j) => j.code === "ai-maintenance")!;
    expect(item.running).toBe(false);
    expect(item.lastRun?.id).toBe("jr-failed");
    expect(item.lastRun?.errorMessage).toBe("boom");
    expect(item.nextEligibleAt).toBe(new Date(partialFinished.getTime() + 24 * 3600_000).toISOString());
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });

  it("下次可执行时间已过或无成功记录时 nextEligibleAt 为 null", async () => {
    mocks.findMany.mockResolvedValue([
      makeRun({
        jobName: "ai-maintenance",
        status: "SUCCESS",
        finishedAt: new Date(Date.now() - 25 * 3600_000),
      }),
    ]);
    const list = await listJobsOverview(actor("ADMIN"));
    expect(list.find((j) => j.code === "ai-maintenance")!.nextEligibleAt).toBeNull();
  });

  it("runJobFromOverview 需要 SYSTEM_OPS.UPDATE：SALES 或仅有 READ 权限均 403 且不执行", async () => {
    await expect(runJobFromOverview(actor("SALES"), "all")).rejects.toMatchObject({ status: 403 });
    await expect(runJobFromOverview(actor("SALES"), "contract-expiring")).rejects.toMatchObject({
      status: 403,
    });

    setRuntimePermissions("SALES", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }]);
    await expect(runJobFromOverview(actor("SALES"), "all")).rejects.toMatchObject({ status: 403 });
    await expect(runJobFromOverview(actor("SALES"), "contract-expiring")).rejects.toMatchObject({
      status: 403,
    });
    expect(mocks.runAllJobs).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("jobName === all 动态调用 runAllJobs(MANUAL, actorId) 并返回 kind=all", async () => {
    const admin = actor("ADMIN", "admin-1");
    const res = await runJobFromOverview(admin, "all");
    expect(mocks.runAllJobs).toHaveBeenCalledTimes(1);
    expect(mocks.runAllJobs.mock.calls[0]?.[0]).toBeInstanceOf(Date);
    expect(mocks.runAllJobs.mock.calls[0]?.[1]).toEqual({ triggerType: "MANUAL", actorId: "admin-1" });
    expect(res).toEqual({
      kind: "all",
      results: [{ job: "contract-expiring", created: 1, scanned: 3, durationMs: 8 }],
    });
  });

  it("未注册或 manualEnabled=false 的任务抛 400 VALIDATION_FAILED，不进入 executeJob", async () => {
    await expect(runJobFromOverview(actor("ADMIN"), "not-exists")).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_FAILED,
    });

    const def = JOB_DEFINITIONS.find((d) => d.code === "contract-expiring")!;
    def.manualEnabled = false;
    await expect(runJobFromOverview(actor("ADMIN"), def.code)).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_FAILED,
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.runAllJobs).not.toHaveBeenCalled();
  });

  it("单任务手动执行透传 executeJob(force=false, MANUAL, actorId)，返回 kind=single 与 jobRun", async () => {
    const def = JOB_DEFINITIONS.find((d) => d.code === "contract-expiring")!;
    const runSpy = vi.fn(async () => ({ created: 4, scanned: 9, summary: { sent: 4 } }));
    def.run = runSpy;
    const admin = actor("ADMIN", "admin-9");

    const res = await runJobFromOverview(admin, def.code);
    expect(res.kind).toBe("single");
    if (res.kind !== "single") throw new Error("unreachable");
    expect(res.skipped).toBe(false);
    expect(res.jobRun).toMatchObject({
      id: "jr-new",
      jobName: "contract-expiring",
      status: "SUCCESS",
      triggerType: "MANUAL",
      triggeredById: "admin-9",
      created: 4,
      scanned: 9,
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.runAllJobs).not.toHaveBeenCalled();
  });

  it("单任务 force=false：minIntervalHours 未满时跳过并返回 reason/nextRunAt/jobRun=null", async () => {
    const finishedAt = new Date(Date.now() - 3600_000);
    mocks.findFirst.mockResolvedValue({ finishedAt });
    const def = JOB_DEFINITIONS.find((d) => d.code === "ai-maintenance")!;
    const runSpy = vi.fn(async () => ({ created: 1 }));
    def.run = runSpy;

    const res = await runJobFromOverview(actor("ADMIN", "admin-2"), "ai-maintenance");
    expect(res.kind).toBe("single");
    if (res.kind !== "single") throw new Error("unreachable");
    expect(res.skipped).toBe(true);
    expect(typeof res.reason).toBe("string");
    expect(res.nextRunAt).toBe(new Date(finishedAt.getTime() + 24 * 3600_000).toISOString());
    expect(res.jobRun).toBeNull();
    expect(runSpy).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("系统任务概览 / 手动执行 / 运行记录 API 路由", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.sessionUser = null;
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
    mocks.findFirst.mockResolvedValue(null);
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.userFindMany.mockResolvedValue([]);
    mocks.audit.mockResolvedValue({});
    mocks.runAllJobs.mockResolvedValue([
      { job: "contract-expiring", created: 1, scanned: 3, durationMs: 8 },
    ]);
  });

  it("GET /api/system/jobs：401/403 拦截，ADMIN 返回 code=0 且 data 为完整概览数组", async () => {
    const r401 = await jobsGET(new Request("http://x/api/system/jobs"));
    expect(r401.status).toBe(401);

    mocks.sessionUser = actor("SALES");
    expect((await jobsGET(new Request("http://x/api/system/jobs"))).status).toBe(403);

    mocks.sessionUser = actor("ADMIN");
    const res = await jobsGET(new Request("http://x/api/system/jobs"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBe(JOB_DEFINITIONS.length);
    expect(body.data[0]).toHaveProperty("minIntervalHours");
    expect(body.data[0]).toHaveProperty("nextEligibleAt");
  });

  it("POST /api/system/jobs/run：zod 校验失败返回 400 VALIDATION_FAILED", async () => {
    mocks.sessionUser = actor("ADMIN");
    for (const payload of [{}, { jobName: "" }, { jobName: "a".repeat(65) }]) {
      const res = await jobRunPOST(
        new Request("http://x/api/system/jobs/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        })
      );
      expect(res.status).toBe(400);
      expect((await res.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    expect(mocks.runAllJobs).not.toHaveBeenCalled();
  });

  it("POST /api/system/jobs/run：all 走 runAllJobs，未注册任务返回 400，无 UPDATE 权限返回 403", async () => {
    expect(
      (
        await jobRunPOST(
          new Request("http://x/api/system/jobs/run", {
            method: "POST",
            body: JSON.stringify({ jobName: "all" }),
          })
        )
      ).status
    ).toBe(401);

    mocks.sessionUser = actor("OPS", "ops-1");
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }]);
    expect(
      (
        await jobRunPOST(
          new Request("http://x/api/system/jobs/run", {
            method: "POST",
            body: JSON.stringify({ jobName: "all" }),
          })
        )
      ).status
    ).toBe(403);

    _resetRuntimePermissionsForTests();
    mocks.sessionUser = actor("ADMIN", "admin-3");
    const allRes = await jobRunPOST(
      new Request("http://x/api/system/jobs/run", {
        method: "POST",
        body: JSON.stringify({ jobName: "all" }),
      })
    );
    expect(allRes.status).toBe(200);
    const allBody = await allRes.json();
    expect(allBody.data.kind).toBe("all");
    expect(allBody.data.results).toHaveLength(1);
    expect(mocks.runAllJobs).toHaveBeenCalledWith(expect.any(Date), {
      triggerType: "MANUAL",
      actorId: "admin-3",
    });

    const badRes = await jobRunPOST(
      new Request("http://x/api/system/jobs/run", {
        method: "POST",
        body: JSON.stringify({ jobName: "unknown-job" }),
      })
    );
    expect(badRes.status).toBe(400);
    expect((await badRes.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
  });

  it("GET /api/system/job-runs：默认分页与过滤参数透传 listJobRuns，ISO 时间与 triggeredByName", async () => {
    mocks.sessionUser = actor("ADMIN");
    const from = new Date("2026-12-01T00:00:00.000Z");
    const to = new Date("2026-12-31T23:59:59.000Z");
    mocks.findMany.mockResolvedValue([
      makeRun({
        id: "jr-list-1",
        startedAt: from,
        finishedAt: null,
        triggeredById: "u-1",
        triggerType: "MANUAL",
      }),
    ]);
    mocks.count.mockResolvedValue(21);
    mocks.userFindMany.mockResolvedValue([{ id: "u-1", name: "李四" }]);

    const res = await jobRunsGET(
      new Request(
        `http://x/api/system/job-runs?page=2&pageSize=10&jobName=contract-expiring&status=SUCCESS&triggerType=MANUAL&batchId=b-9&from=${encodeURIComponent(
          from.toISOString()
        )}&to=${encodeURIComponent(to.toISOString())}`
      )
    );
    expect(res.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        jobName: "contract-expiring",
        status: "SUCCESS",
        triggerType: "MANUAL",
        batchId: "b-9",
        startedAt: { gte: from, lte: to },
      },
      orderBy: [{ startedAt: "desc" }],
      skip: 10,
      take: 10,
    });
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({ total: 21, page: 2, pageSize: 10 });
    expect(body.data.list[0]).toMatchObject({
      id: "jr-list-1",
      startedAt: from.toISOString(),
      finishedAt: null,
      triggeredByName: "李四",
    });
  });

  it("GET /api/system/job-runs：默认 page=1/pageSize=20，非法分页或日期 400，权限不足 403", async () => {
    mocks.sessionUser = actor("ADMIN");
    const defaultRes = await jobRunsGET(new Request("http://x/api/system/job-runs"));
    expect(defaultRes.status).toBe(200);
    expect((await defaultRes.json()).data).toMatchObject({ page: 1, pageSize: 20 });
    expect(mocks.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ skip: 0, take: 20 }));

    for (const qs of ["page=0", "pageSize=101", "from=not-a-date"]) {
      const bad = await jobRunsGET(new Request(`http://x/api/system/job-runs?${qs}`));
      expect(bad.status).toBe(400);
      expect((await bad.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }

    mocks.sessionUser = actor("SALES");
    expect((await jobRunsGET(new Request("http://x/api/system/job-runs"))).status).toBe(403);
  });
});
