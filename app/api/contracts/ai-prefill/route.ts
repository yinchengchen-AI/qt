import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { enqueuePrefillTask } from "@/server/services/ai/orchestrator";

export const runtime = "nodejs";
const bodySchema = z.object({
  attachmentId: z.string().min(1).max(64),
  mode: z.enum(["CREATE", "EDIT"]),
  contractId: z.string().min(1).max(64).optional(),
  force: z.boolean().optional(),
  reextract: z.boolean().optional()
}).strict().superRefine((v, ctx) => {
  if (v.mode === "EDIT" && !v.contractId) {
    ctx.addIssue({ code: "custom", path: ["contractId"], message: "编辑模式预填必须提供 contractId" });
  }
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = bodySchema.parse(await req.json());
      return ok(await enqueuePrefillTask(user, body));
    } catch (e) {
      return err(e);
    }
  });
}
