import { err, ok } from "@/lib/api";
import { runWithRequestContext } from "@/lib/request-context";
import { requireSession } from "@/lib/session";
import { annualSummaryQuerySchema } from "@/lib/validators/annual-summary";
import { getAnnualSummary } from "@/server/services/annual-summary";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const parsed = annualSummaryQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      const year = parsed.year ?? new Date().getFullYear();
      return ok(await getAnnualSummary(user, year));
    } catch (error) {
      return err(error);
    }
  });
}
