import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getReconciliationSummary } from "@/server/services/reconciliation";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const data = await getReconciliationSummary(user);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
