import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { _resetRuntimePermissionsForTests, RESOURCE, ACTION, setRuntimePermissions } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import type { JobRun } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  sessionUser: null as SessionUser | null,
  runAllJobs: vi.fn(async (_now?: Date, _opts?: { triggerType?: "CRON" | "MANUAL"; actorId?: string }) => [
    { job: "job-a", created: 1, scanned: 2, durationMs: 5 },
  ]),
  getJobDefinition: vi.fn(),
  executeJob: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => {
    if (!mocks.sessionUser) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
    return mocks.sessionUser;
  }),
}));
vi.mock("@/server/jobs/runner", () => ({ runAllJobs: mocks.runAllJobs }));
vi.mock("@/server/jobs/registry", () => ({ getJobDefinition: mocks.getJobDefinition }));
vi.mock("@/server/services/system/jobs", () => ({ executeJob: mocks.executeJob }));

import { POST as runAllPOST } from "@/app/api/jobs/run-all/route";
import { POST as jobPOST } from "@/app/api/jobs/[job]/route";
import { POST as certExpirePOST } from "@/app/api/jobs/certificates/expire-check/route";

function makeSessionUser(roleCode: SessionUser["roleCode"], id = "u1"): SessionUser {
  return { id, employeeNo: id, name: id, email: `${id}@x.com`, roleCode, permissions: [] };
}

function makeJobRun(overrides: Partial<JobRun> = {}): JobRun {
  return {
    id: "jr-1",
    jobName: "contract-expiring",
    batchId: null,
    triggerType: "CRON",
    triggeredById: null,
    status: "SUCCESS",
    startedAt: new Date("2026-12-29T00:00:00Z"),
    finishedAt: new Date("2026-12-29T00:00:01Z"),
    durationMs: 100,
    scanned: 4,
    created: 2,
    updated: 0,
    summary: null,
    errorMessage: null,
    ...overrides,
  };
}

function post(url: string, init?: RequestInit) {
  return new Request(url, { method: "POST", ...init });
}

describe("/api/jobs/* 统一双通道路由契约", () => {
  const OLD_SECRET = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = "route-secret";
    _resetRuntimePermissionsForTests();
    mocks.sessionUser = null;
    mocks.runAllJobs.mockReset();
    mocks.runAllJobs.mockResolvedValue([{ job: "job-a", created: 1, scanned: 2, durationMs: 5 }]);
    mocks.getJobDefinition.mockReset();
    mocks.executeJob.mockReset();
  });

  afterEach(() => {
    if (OLD_SECRET === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = OLD_SECRET;
  });

  it("run-all：cron Bearer 走 CRON/source=cron，session 有 SYSTEM_OPS.UPDATE 走 MANUAL/source=session", async () => {
    const cronRes = await runAllPOST(post("http://x/api/jobs/run-all", { headers: { Authorization: "Bearer route-secret" } }));
    expect(cronRes.status).toBe(200);
    const cronBody = await cronRes.json();
    expect(cronBody.data.source).toBe("cron");
    expect(typeof cronBody.data.at).toBe("string");
    expect(mocks.runAllJobs.mock.calls[0]?.[1]).toEqual({ triggerType: "CRON" });

    mocks.sessionUser = makeSessionUser("OPS", "u-ops");
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.UPDATE] }]);
    const sessionRes = await runAllPOST(post("http://x/api/jobs/run-all"));
    expect(sessionRes.status).toBe(200);
    const sessionBody = await sessionRes.json();
    expect(sessionBody.data.source).toBe("session");
    expect(mocks.runAllJobs.mock.calls[1]?.[1]).toEqual({ triggerType: "MANUAL", actorId: "u-ops" });
  });

  it("run-all：未登录 401，无 SYSTEM_OPS.UPDATE 权限 403", async () => {
    expect((await runAllPOST(post("http://x/api/jobs/run-all"))).status).toBe(401);
    mocks.sessionUser = makeSessionUser("SALES", "u-sales");
    expect((await runAllPOST(post("http://x/api/jobs/run-all"))).status).toBe(403);
  });

  it("[job]：weekly-business-report 返回 410，run-all 委托 runAllJobs", async () => {
    const ctx = (job: string) => ({ params: Promise.resolve({ job }) });
    const headers = { "x-cron-secret": "route-secret" };
    const w = await jobPOST(post("http://x/api/jobs/weekly-business-report", { headers }), ctx("weekly-business-report"));
    expect(w.status).toBe(410);

    const all = await jobPOST(post("http://x/api/jobs/run-all", { headers }), ctx("run-all"));
    expect(all.status).toBe(200);
    const body = await all.json();
    expect(body.data.results).toHaveLength(1);
    expect(body.data).not.toHaveProperty("source");
    expect(mocks.runAllJobs.mock.calls[0]?.[1]).toEqual({ triggerType: "CRON" });
  });

  it("[job]：动态查注册表（不写死枚举），未注册或 manualEnabled=false 抛 400 VALIDATION_FAILED", async () => {
    mocks.getJobDefinition.mockReturnValue(undefined);
    const r1 = await jobPOST(
      post("http://x/api/jobs/not-registered", { headers: { Authorization: "Bearer route-secret" } }),
      { params: Promise.resolve({ job: "not-registered" }) },
    );
    expect(r1.status).toBe(400);
    expect((await r1.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);

    mocks.getJobDefinition.mockReturnValue({ code: "job-b", manualEnabled: false });
    const r2 = await jobPOST(
      post("http://x/api/jobs/job-b", { headers: { Authorization: "Bearer route-secret" } }),
      { params: Promise.resolve({ job: "job-b" }) },
    );
    expect(r2.status).toBe(400);
    expect(mocks.executeJob).not.toHaveBeenCalled();
  });

  it("[job]：已注册 manualEnabled 任务透传 force，返回 results/skipped/jobRun 且失败带 error", async () => {
    mocks.getJobDefinition.mockReturnValue({ code: "audit-log-archive", manualEnabled: true });
    mocks.executeJob.mockResolvedValueOnce({
      skipped: false,
      jobRun: makeJobRun({ jobName: "audit-log-archive", status: "PARTIAL", errorMessage: "归档部分失败", updated: 3 }),
    });
    const res = await jobPOST(
      post("http://x/api/jobs/audit-log-archive", {
        headers: { "x-cron-secret": "route-secret", "content-type": "application/json" },
        body: JSON.stringify({ force: true }),
      }),
      { params: Promise.resolve({ job: "audit-log-archive" }) },
    );
    expect(res.status).toBe(200);
    expect(mocks.executeJob).toHaveBeenCalledWith({
      code: "audit-log-archive",
      triggerType: "CRON",
      force: true,
    });
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(body.data.skipped).toBe(false);
    expect(body.data.jobRun.status).toBe("PARTIAL");
    expect(body.data.results[0]).toMatchObject({ job: "audit-log-archive", created: 2, scanned: 4, durationMs: 100, error: "归档部分失败" });

    mocks.executeJob.mockResolvedValueOnce({ skipped: true, reason: "最小间隔未满", jobRun: null });
    const skipRes = await jobPOST(
      post("http://x/api/jobs/audit-log-archive", {
        headers: { Authorization: "Bearer route-secret", "content-type": "application/json" },
        body: "not-json",
      }),
      { params: Promise.resolve({ job: "audit-log-archive" }) },
    );
    expect(skipRes.status).toBe(200);
    expect(mocks.executeJob).toHaveBeenLastCalledWith({
      code: "audit-log-archive",
      triggerType: "CRON",
      force: false,
    });
    const skipBody = await skipRes.json();
    expect(skipBody.data).toMatchObject({ skipped: true, results: [], jobRun: null });
  });

  it("certificates/expire-check：支持 x-cron-secret 与 session，force=true 且保留外层 data 形状", async () => {
    const jr = makeJobRun({ jobName: "certificate-expiry-check", status: "SUCCESS" });
    mocks.executeJob.mockResolvedValueOnce({ skipped: false, jobRun: jr });
    const cronRes = await certExpirePOST(post("http://x/api/jobs/certificates/expire-check", { headers: { "x-cron-secret": "route-secret" } }));
    expect(cronRes.status).toBe(200);
    const cronBody = await cronRes.json();
    expect(cronBody.data.data.id).toBe("jr-1");
    expect(mocks.executeJob).toHaveBeenCalledWith({
      code: "certificate-expiry-check",
      triggerType: "CRON",
      force: true,
    });

    mocks.sessionUser = makeSessionUser("ADMIN", "u-admin");
    mocks.executeJob.mockResolvedValueOnce({ skipped: true, reason: "执行中", jobRun: null });
    const sessionRes = await certExpirePOST(post("http://x/api/jobs/certificates/expire-check"));
    expect(sessionRes.status).toBe(200);
    expect((await sessionRes.json()).data.data).toEqual({ skipped: true });
    expect(mocks.executeJob).toHaveBeenLastCalledWith({
      code: "certificate-expiry-check",
      triggerType: "MANUAL",
      actorId: "u-admin",
      force: true,
    });

    mocks.sessionUser = null;
    expect((await certExpirePOST(post("http://x/api/jobs/certificates/expire-check"))).status).toBe(401);
  });
});
