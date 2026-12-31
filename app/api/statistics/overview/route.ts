import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { getStatisticsOverview } from "@/server/services/statistics/overview-service";
const query = z.object({
  preset: z.enum(["month", "quarter", "year"]).optional(),
  range: z.enum(["month", "quarter", "year"]).optional(),
  from: z.string().optional(),
  to: z.string().optional()
});
export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = query.parse(Object.fromEntries(url.searchParams));
      const data = await getStatisticsOverview(user, parsed);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
