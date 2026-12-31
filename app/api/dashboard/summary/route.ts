import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getDashboardSummary } from "@/server/services/dashboard";

const query = z.object({
  range: z.enum(["month", "quarter", "year"]).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional()
}).superRefine((value, context) => {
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
      const summary = await getDashboardSummary(user, parsed);
      return ok(summary);
    } catch (e) {
      return err(e);
    }
  });
}
