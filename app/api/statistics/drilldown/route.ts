import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getDashboardDrilldown } from "@/server/services/dashboard/drilldown";
import { drilldownQuerySchema } from "@/lib/validators/drilldown";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = drilldownQuerySchema.parse(Object.fromEntries(url.searchParams));
      const result = await getDashboardDrilldown(user, parsed);
      return ok(result);
    } catch (e) {
      return err(e);
    }
  });
}
