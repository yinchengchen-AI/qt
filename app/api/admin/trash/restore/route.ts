import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { restoreTrashItems } from "@/server/services/admin/trash";

const itemSchema = z.object({
  entityType: z.string().min(1).max(50),
  id: z.string().min(1).max(64),
  overrides: z
    .object({
      contractNo: z.string().trim().max(50).optional(),
      unifiedSocialCreditCode: z.string().trim().max(32).nullable().optional(),
    })
    .optional(),
  restoreWithParent: z.boolean().optional(),
});

const bodySchema = z.union([
  z.object({ items: z.array(itemSchema).min(1).max(100) }),
  itemSchema,
]);

// POST /api/admin/trash/restore — 批量/带 overrides 恢复 (兼容单对象与 { items })
export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const input = bodySchema.parse(await req.json());
      const items = "items" in input ? input.items : [input];
      const data = await restoreTrashItems(user, items);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
