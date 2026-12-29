import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { batchSetDictStatus } from "@/server/services/admin/dictionary";

const batchStatusSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  isActive: z.boolean(),
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = await req.json();
      const input = batchStatusSchema.parse(body);
      return ok(await batchSetDictStatus(user, input.ids, input.isActive));
    } catch (e) {
      return err(e);
    }
  });
}
