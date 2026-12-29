import { executeJob } from "@/server/services/system/jobs";
import { JOB_DEFINITIONS } from "@/server/jobs/registry";

/** 兼容 server/jobs/runner.ts 的 JobResult 返回结构（避免顶层反向 import runner 形成环） */
export type JobResult = {
  job: string;
  created: number;
  scanned: number;
  updated?: number;
  durationMs: number;
  error?: string;
  skipped?: boolean;
};

const RUN_ALL_CONCURRENCY = 4;

async function runOne(
  code: string,
  triggerType: "CRON" | "MANUAL",
  actorId: string | undefined,
  batchId: string
): Promise<JobResult> {
  try {
    const r = await executeJob({
      code,
      triggerType,
      batchId,
      ...(actorId !== undefined ? { actorId } : {}),
    });
    if (r.skipped || !r.jobRun) {
      return { job: code, created: 0, scanned: 0, durationMs: 0, skipped: true };
    }
    const jr = r.jobRun;
    return {
      job: code,
      created: jr.created ?? 0,
      scanned: jr.scanned ?? 0,
      updated: jr.updated ?? 0,
      durationMs: jr.durationMs ?? 0,
      ...(jr.status === "FAILED" || jr.status === "PARTIAL"
        ? { error: jr.errorMessage ?? "任务部分失败" }
        : {}),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn(`[runAllJobs] ${code} failed:`, msg);
    return { job: code, created: 0, scanned: 0, durationMs: 0, error: msg };
  }
}

/** 按注册表 inRunAll 过滤，共享 batchId，以受控并发 4 执行全部任务 */
export async function runAllJobsViaRegistry(opts: {
  now?: Date;
  triggerType: "CRON" | "MANUAL";
  actorId?: string;
}): Promise<JobResult[]> {
  const jobs = JOB_DEFINITIONS.filter((j) => j.inRunAll);
  const batchId = crypto.randomUUID();
  const results: JobResult[] = new Array(jobs.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < jobs.length) {
      const index = cursor++;
      const def = jobs[index]!;
      results[index] = await runOne(def.code, opts.triggerType, opts.actorId, batchId);
    }
  };

  const workerCount = Math.min(RUN_ALL_CONCURRENCY, jobs.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
