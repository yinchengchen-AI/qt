import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { listJobRuns, type ListJobRunsParams } from "@/server/services/system/jobs";

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  jobName: z.string().optional(),
  status: z.string().optional(),
  triggerType: z.string().optional(),
  batchId: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const parsed = querySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      const params: ListJobRunsParams = {
        page: parsed.page,
        pageSize: parsed.pageSize,
        ...(parsed.jobName !== undefined ? { jobName: parsed.jobName } : {}),
        ...(parsed.status !== undefined ? { status: parsed.status } : {}),
        ...(parsed.triggerType !== undefined ? { triggerType: parsed.triggerType } : {}),
        ...(parsed.batchId !== undefined ? { batchId: parsed.batchId } : {}),
        ...(parsed.from !== undefined ? { from: parsed.from } : {}),
        ...(parsed.to !== undefined ? { to: parsed.to } : {}),
      };
      return ok(await listJobRuns(user, params));
    } catch (e) {
      return err(e);
    }
  });
}
