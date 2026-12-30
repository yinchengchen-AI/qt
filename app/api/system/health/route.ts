import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getSystemHealth } from "@/server/services/system/health";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      return ok(await getSystemHealth(user));
    } catch (e) {
      return err(e);
    }
  });
}
