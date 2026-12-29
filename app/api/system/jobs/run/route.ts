import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { runJobFromOverview } from "@/server/services/system/jobs";

const bodySchema = z.object({
  jobName: z.string().min(1).max(64),
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = bodySchema.parse(await req.json().catch(() => ({})));
      return ok(await runJobFromOverview(user, body.jobName));
    } catch (e) {
      return err(e);
    }
  });
}
