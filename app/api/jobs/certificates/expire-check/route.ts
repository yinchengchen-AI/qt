// POST /api/jobs/certificates/expire-check
// 双通道鉴权（CRON_SECRET Bearer / x-cron-secret 或 session SYSTEM_OPS.UPDATE），走 executeJob 落 JobRun
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { assertCronOrPermission } from "@/server/auth/job-auth";
import { executeJob } from "@/server/services/system/jobs";

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const auth = await assertCronOrPermission(req);
      const r = await executeJob({
        code: "certificate-expiry-check",
        triggerType: auth.via === "cron" ? "CRON" : "MANUAL",
        ...(auth.via === "session" ? { actorId: auth.user.id } : {}),
        force: true,
      });
      return ok({ data: r.jobRun ?? { skipped: true } });
    } catch (e) {
      return err(e);
    }
  });
}
