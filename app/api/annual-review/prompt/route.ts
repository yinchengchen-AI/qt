import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getAnnualReviewPrompt } from "@/server/services/annual-review/prompt";

const PRIVATE_NO_STORE = { headers: { "Cache-Control": "private, no-store" } };

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      return ok(await getAnnualReviewPrompt(user), PRIVATE_NO_STORE);
    } catch (e) {
      return err(e);
    }
  });
}
