import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { preflightTrashRestore } from "@/server/services/admin/trash";

const itemSchema = z.object({
  entityType: z.string().min(1).max(50),
  id: z.string().min(1).max(64),
});

const bodySchema = z.union([
  z.object({ items: z.array(itemSchema).min(1).max(100) }),
  itemSchema,
]);

// POST /api/admin/trash/preflight — 恢复前预检 (兼容单对象与 { items })
export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const input = bodySchema.parse(await req.json());
      const items = "items" in input ? input.items : [input];
      const data = await preflightTrashRestore(user, items);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
