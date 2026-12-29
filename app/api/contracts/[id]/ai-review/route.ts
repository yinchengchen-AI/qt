import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { enqueueReviewTask, getContractReviewPageState } from "@/server/services/ai/orchestrator";

export const runtime = "nodejs";
const bodySchema = z.object({
  attachmentId: z.string().min(1).max(64),
  focus: z.string().trim().max(100).optional(),
  force: z.boolean().optional(),
  reextract: z.boolean().optional()
}).strict();

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await ctx.params;
      const attachmentId = new URL(req.url).searchParams.get("attachmentId") || undefined;
      return ok(await getContractReviewPageState(user, id, attachmentId));
    } catch (e) {
      return err(e);
    }
  });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await ctx.params;
      const body = bodySchema.parse(await req.json());
      return ok(await enqueueReviewTask(user, id, body));
    } catch (e) {
      return err(e);
    }
  });
}
