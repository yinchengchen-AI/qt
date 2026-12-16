// 定时任务入口：POST /api/jobs/{job}
// - job=run-all：跑全部
// - job=contract-expiring / invoice-overdue：单跑
// 鉴权：仅 ADMIN 可调；生产环境建议用 CRON_SECRET header
import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err, ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { requireSession } from "@/server/auth/session";
import {
  runAllJobs,
  contractExpiringJob,
  invoiceOverdueJob,
} from "@/server/jobs/runner";
import { tickStaleContracts } from "@/server/jobs/stale-contract";
import { runWeeklyBusinessReport } from "@/server/jobs/weekly-business-report";

const jobEnum = z.enum([
  "run-all",
  "contract-expiring",
  "invoice-overdue",
  "contract-stale-notify",
  "weekly-business-report",
]);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ job: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      if (user.roleCode !== "ADMIN") {
        throw new ApiError(
          ERROR_CODES.FORBIDDEN,
          "仅管理员可触发定时任务",
          403,
        );
      }
      const { job } = await params;
      const parsed = jobEnum.parse(job);
      const now = new Date();
      const results =
        parsed === "run-all"
          ? await runAllJobs(now)
          : parsed === "contract-expiring"
            ? [await contractExpiringJob(now)]
            : parsed === "invoice-overdue"
              ? [await invoiceOverdueJob(now)]
              : parsed === "contract-stale-notify"
                ? [await tickStaleContracts(now)]
                : parsed === "weekly-business-report"
                  // 管理后台手动触发 = 手动补跑, force 跳过"仅周一"判断 (entityKey 仍周幂等)
                  ? [await runWeeklyBusinessReport(now, { force: true })]
                  : (() => { throw new ApiError(ERROR_CODES.INTERNAL_ERROR, `unknown job: ${parsed}`, 500); })();
      return ok({ at: now.toISOString(), results });
    } catch (e) {
      return err(e);
    }
  });
}
