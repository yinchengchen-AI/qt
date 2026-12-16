import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { getEmployeePerformance } from "@/server/services/statistics";
import { resolveDateRangeQuery } from "@/lib/shared/date-range";

const query = z.object({
  userId: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = query.parse(Object.fromEntries(url.searchParams));
      const range = resolveDateRangeQuery(parsed);
      const data = await getEmployeePerformance(user, parsed.userId, range);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
