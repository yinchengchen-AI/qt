import { describe, it, expect, vi, beforeEach } from "vitest";
import type { JobRun } from "@prisma/client";

type FakeJobRunInit = Omit<Partial<JobRun>, "durationMs" | "updated"> &
  Pick<JobRun, "status"> & { durationMs?: number | null; updated?: number | null };

function makeJobRun(init: FakeJobRunInit): JobRun {
  return {
    id: `jr-${init.jobName ?? "x"}`,
    jobName: "job",
    batchId: null,
    triggerType: "CRON",
    triggeredById: null,
    startedAt: new Date(),
    finishedAt: new Date(),
    durationMs: 10,
    scanned: 0,
    created: 0,
    updated: 0,
    summary: null,
    errorMessage: null,
    ...init,
  } as JobRun;
}

const mocks = vi.hoisted(() => ({
  executeJob: vi.fn(),
  definitions: [] as Array<{ code: string; inRunAll: boolean }>,
}));

vi.mock("@/server/services/system/jobs", () => ({
  executeJob: mocks.executeJob,
}));

vi.mock("@/server/jobs/registry", () => ({
  JOB_DEFINITIONS: mocks.definitions,
}));

import { runAllJobsViaRegistry } from "@/server/jobs/run-all";
import { executeJob } from "@/server/services/system/jobs";

describe("runAllJobsViaRegistry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.definitions.splice(
      0,
      mocks.definitions.length,
      { code: "job-a", inRunAll: true },
      { code: "job-b", inRunAll: true },
      { code: "job-skip-all", inRunAll: false },
    );
    mocks.executeJob.mockImplementation(async ({ code }: { code: string }) =>
      code === "job-a"
        ? { skipped: false, jobRun: makeJobRun({ jobName: code, status: "SUCCESS", created: 3, scanned: 10, updated: 1, durationMs: 25 }) }
        : { skipped: true, reason: "最小间隔未满", jobRun: null },
    );
  });

  it("仅跑 inRunAll 的任务并把结果映射为兼容 JobResult", async () => {
    const list = await runAllJobsViaRegistry({ now: new Date(), triggerType: "CRON" });
    expect(executeJob).toHaveBeenCalledTimes(2);
    expect(vi.mocked(executeJob).mock.calls.map((c) => c[0].code)).toEqual(["job-a", "job-b"]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ job: "job-a", created: 3, scanned: 10, updated: 1, durationMs: 25 });
    expect(list[0]).not.toHaveProperty("error");
    expect(list[1]).toMatchObject({ job: "job-b", skipped: true, created: 0, scanned: 0, durationMs: 0 });
  });

  it("所有子任务共享同一 batchId 并透传 triggerType 与 actorId", async () => {
    await runAllJobsViaRegistry({ triggerType: "MANUAL", actorId: "user-42" });
    const calls = vi.mocked(executeJob).mock.calls.map((c) => c[0]);
    expect(calls).toHaveLength(2);
    const batchId = calls[0]?.batchId;
    expect(typeof batchId).toBe("string");
    expect(batchId).toBeTruthy();
    for (const c of calls) {
      expect(c).toMatchObject({ triggerType: "MANUAL", actorId: "user-42", batchId });
    }
  });

  it("skipped=false 但 jobRun 为 null 时也按跳过处理", async () => {
    mocks.executeJob.mockResolvedValue({ skipped: false, jobRun: null });
    const list = await runAllJobsViaRegistry({ triggerType: "CRON" });
    expect(list[0]).toEqual({ job: "job-a", created: 0, scanned: 0, durationMs: 0, skipped: true });
  });

  it("FAILED / PARTIAL 任务带 error 字段，errorMessage 为空时给默认文案", async () => {
    mocks.executeJob.mockImplementation(async ({ code }: { code: string }) => ({
      skipped: false,
      jobRun:
        code === "job-a"
          ? makeJobRun({ jobName: code, status: "FAILED", errorMessage: "DB 连接失败", durationMs: null, updated: null })
          : makeJobRun({ jobName: code, status: "PARTIAL", errorMessage: null }),
    }));
    const list = await runAllJobsViaRegistry({ triggerType: "CRON" });
    expect(list[0]).toMatchObject({ job: "job-a", error: "DB 连接失败", durationMs: 0, updated: 0 });
    expect(list[1]).toMatchObject({ job: "job-b", error: "任务部分失败" });
  });

  it("单个 executeJob 抛 409 等异常不影响其它任务，记为 error 结果", async () => {
    mocks.executeJob.mockImplementation(async ({ code }: { code: string }) => {
      if (code === "job-a") throw Object.assign(new Error("该任务正在执行中，请稍后重试"), { status: 409 });
      return { skipped: false, jobRun: makeJobRun({ jobName: code, status: "SUCCESS", created: 5 }) };
    });
    const list = await runAllJobsViaRegistry({ triggerType: "MANUAL" });
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      job: "job-a",
      created: 0,
      scanned: 0,
      durationMs: 0,
      error: "该任务正在执行中，请稍后重试",
    });
    expect(list[1]).toMatchObject({ job: "job-b", created: 5 });
  });

  it("受控并发上限为 4 且结果顺序与注册表一致", async () => {
    mocks.definitions.splice(
      0,
      mocks.definitions.length,
      ...Array.from({ length: 10 }, (_, i) => ({ code: `job-${i}`, inRunAll: true })),
    );
    let active = 0;
    let maxActive = 0;
    const batchIds = new Set<string | undefined>();
    mocks.executeJob.mockImplementation(async ({ code, batchId }: { code: string; batchId?: string }) => {
      batchIds.add(batchId);
      active++;
      maxActive = Math.max(maxActive, active);
      const idx = Number(code.split("-")[1]);
      await new Promise((resolve) => setTimeout(resolve, idx === 0 ? 40 : 15));
      active--;
      return { skipped: false, jobRun: makeJobRun({ jobName: code, status: "SUCCESS", created: idx }) };
    });
    const list = await runAllJobsViaRegistry({ triggerType: "CRON" });
    expect(maxActive).toBe(4);
    expect(batchIds.size).toBe(1);
    expect(list.map((r) => r.job)).toEqual(mocks.definitions.map((d) => d.code));
    expect(list.map((r) => r.created)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});
