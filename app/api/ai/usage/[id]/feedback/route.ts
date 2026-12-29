import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { submitAiUsageFeedback } from "@/server/services/ai/orchestrator";

export const runtime = "nodejs";
const idSchema = z.string().min(1).max(64);
const bodySchema = z.object({ feedback: z.enum(["HELPFUL", "INACCURATE"]) }).strict();

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await ctx.params;
      const body = bodySchema.parse(await req.json());
      return ok(await submitAiUsageFeedback(user, idSchema.parse(id), body.feedback));
    } catch (e) {
      return err(e);
    }
  });
}
