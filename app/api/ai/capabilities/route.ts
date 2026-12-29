import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { buildCapabilities } from "@/server/services/ai/orchestrator";

export const runtime = "nodejs";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      await requireSession();
      return ok(buildCapabilities());
    } catch (e) {
      return err(e);
    }
  });
}
