import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { reorder } from "@/server/services/admin/dictionary";
import { dictReorderSchema } from "@/lib/validators/dictionary";

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = await req.json();
      const { items } = dictReorderSchema.parse(body);
      const data = await reorder(user, items);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
