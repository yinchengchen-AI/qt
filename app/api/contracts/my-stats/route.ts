import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { getMyStats } from "@/server/services/contract/workbench";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const data = await getMyStats(user);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
