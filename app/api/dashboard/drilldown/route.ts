import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getDashboardDrilldown } from "@/server/services/dashboard/drilldown";
import { DASHBOARD_DRILLDOWN_TYPES, DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS } from "@/lib/types/dashboard";

const query = z.object({
  type: z.enum(DASHBOARD_DRILLDOWN_TYPES),
  range: z.enum(["month", "quarter", "year"]).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  bucket: z.enum(DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10)
}).superRefine((value, context) => {
  if (value.bucket !== undefined && value.type !== "receivable") {
    context.addIssue({ code: "custom", path: ["bucket"], message: "bucket 仅用于应收钻取" });
  }
  if (!value.range && value.from && value.to && new Date(value.from).getTime() > new Date(value.to).getTime()) {
    context.addIssue({ code: "custom", path: ["from"], message: "from 不能晚于 to" });
  }
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = query.parse(Object.fromEntries(url.searchParams));
      const result = await getDashboardDrilldown(user, parsed);
      return ok(result);
    } catch (e) {
      return err(e);
    }
  });
}
