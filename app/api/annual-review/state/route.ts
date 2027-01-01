import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { annualReviewStateBodySchema } from "@/lib/validators/annual-review";
import { updateAnnualReviewUserState } from "@/server/services/annual-review/prompt";

const PRIVATE_NO_STORE = { headers: { "Cache-Control": "private, no-store" } };

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const raw = await req.json().catch(() => null);
      const input = annualReviewStateBodySchema.parse(raw);
      const data = await updateAnnualReviewUserState(user, input.year, input.action);
      return ok(data, PRIVATE_NO_STORE);
    } catch (e) {
      return err(e);
    }
  });
}
