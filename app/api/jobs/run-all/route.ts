// 定时任务批量入口：POST /api/jobs/run-all
// 双通道鉴权：CRON_SECRET（Bearer / x-cron-secret）或登录 session（SYSTEM_OPS.UPDATE）
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { runAllJobs } from "@/server/jobs/runner";
import { assertCronOrPermission } from "@/server/auth/job-auth";

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const auth = await assertCronOrPermission(req);
      const now = new Date();
      const results = await runAllJobs(now, {
        triggerType: auth.via === "cron" ? "CRON" : "MANUAL",
        ...(auth.via === "session" ? { actorId: auth.user.id } : {}),
      });
      return ok({
        at: now.toISOString(),
        results,
        source: auth.via === "cron" ? "cron" : "session",
      });
    } catch (e) {
      return err(e);
    }
  });
}
