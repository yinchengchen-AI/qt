import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { getPerformanceRanking } from "@/server/services/statistics";
import { resolveStatsRange } from "@/lib/shared/date-range";

// 统一业绩排行:owner / signer / region 三维度,支持 preset 快捷区间 (month/quarter/year)
const query = z.object({
  dimension: z.enum(["owner", "signer", "region"]).default("owner"),
  preset: z.enum(["month", "quarter", "year"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = query.parse(Object.fromEntries(url.searchParams));
      const range = resolveStatsRange(parsed);
      const rows = await getPerformanceRanking(user, parsed.dimension, range, parsed.limit);
      return ok({ rows, range });
    } catch (e) {
      return err(e);
    }
  });
}
