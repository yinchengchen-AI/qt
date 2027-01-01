// 账龄趋势(近 N 天,in-memory 重算)
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { agingTrendQuerySchema } from "@/lib/validators/statistics";
import { getAgingTrend } from "@/server/services/statistics";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = agingTrendQuerySchema.parse(Object.fromEntries(url.searchParams));
      const data = await getAgingTrend(user, {
        days: parsed.days,
        basis: parsed.basis
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
