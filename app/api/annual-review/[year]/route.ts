import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { annualReviewYearParamSchema } from "@/lib/validators/annual-review";
import { getAnnualReviewData } from "@/server/services/annual-review/service";

const PRIVATE_NO_STORE = { headers: { "Cache-Control": "private, no-store" } };

export async function GET(
  req: Request,
  { params }: { params: Promise<{ year: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { year: rawYear } = await params;
      const { year } = annualReviewYearParamSchema.parse({ year: rawYear });
      return ok(await getAnnualReviewData(user, year), PRIVATE_NO_STORE);
    } catch (e) {
      return err(e);
    }
  });
}
