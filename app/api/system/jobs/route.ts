import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { listJobsOverview } from "@/server/services/system/jobs";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      return ok(await listJobsOverview(user));
    } catch (e) {
      return err(e);
    }
  });
}
