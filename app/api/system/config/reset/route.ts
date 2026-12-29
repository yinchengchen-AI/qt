import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { resetConfigOverrides } from "@/server/services/system/config";

const resetBodySchema = z.object({
  keys: z.array(z.string().min(1)).min(1).max(50),
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = resetBodySchema.parse(await req.json().catch(() => ({})));
      return ok(await resetConfigOverrides(user, body.keys));
    } catch (e) {
      return err(e);
    }
  });
}
