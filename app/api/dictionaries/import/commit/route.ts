import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { err, ok } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { commitDictImport } from "@/server/services/admin/dictionary-import";

const commitSchema = z.object({
  category: z.string().min(1),
  mode: z.enum(["createOnly", "upsertLabel"]).default("createOnly"),
  rows: z
    .array(
      z.object({
        code: z.unknown(),
        label: z.unknown(),
        sort: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(2000),
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const input = commitSchema.parse(await req.json());
      return ok(await commitDictImport(user, input));
    } catch (e) {
      return err(e);
    }
  });
}
