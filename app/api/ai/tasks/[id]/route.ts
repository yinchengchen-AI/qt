import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getOwnTaskStatus } from "@/server/services/ai/orchestrator";

export const runtime = "nodejs";
const idSchema = z.string().min(1).max(64);

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await ctx.params;
      const data = await getOwnTaskStatus(user, idSchema.parse(id));
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
