// 定时任务入口：POST /api/jobs/{job}
// - job=run-all：跑全部 inRunAll 注册任务
// - 其它 job：运行时查 getJobDefinition(job)，需已注册且 manualEnabled
// 鉴权：CRON_SECRET（Bearer / x-cron-secret）或登录 session（SYSTEM_OPS.UPDATE）
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err, ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { runAllJobs } from "@/server/jobs/runner";
import { getJobDefinition } from "@/server/jobs/registry";
import { executeJob } from "@/server/services/system/jobs";
import { assertCronOrPermission } from "@/server/auth/job-auth";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ job: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const auth = await assertCronOrPermission(req);
      const { job } = await params;
      if (job === "weekly-business-report") {
        throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "经营周报推送已停用", 410);
      }
      const triggerType = auth.via === "cron" ? "CRON" : "MANUAL";
      const now = new Date();
      if (job === "run-all") {
        const results = await runAllJobs(now, {
          triggerType,
          ...(auth.via === "session" ? { actorId: auth.user.id } : {}),
        });
        return ok({ at: now.toISOString(), results });
      }
      const def = getJobDefinition(job);
      if (!def || !def.manualEnabled) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `未知或不支持的任务: ${job}`, 400);
      }
      const body = (await req.json().catch(() => ({}))) as { force?: unknown } | null;
      const r = await executeJob({
        code: job,
        triggerType,
        ...(auth.via === "session" ? { actorId: auth.user.id } : {}),
        force: body?.force === true,
      });
      return ok({
        at: new Date().toISOString(),
        results: r.jobRun
          ? [
              {
                job,
                created: r.jobRun.created ?? 0,
                scanned: r.jobRun.scanned ?? 0,
                updated: r.jobRun.updated ?? 0,
                durationMs: r.jobRun.durationMs ?? 0,
                ...(r.jobRun.status === "FAILED" || r.jobRun.status === "PARTIAL"
                  ? { error: r.jobRun.errorMessage ?? "失败" }
                  : {}),
              },
            ]
          : [],
        skipped: r.skipped,
        jobRun: r.jobRun,
      });
    } catch (e) {
      return err(e);
    }
  });
}
