import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { getTrashList, restoreRecord } from "@/server/services/admin/trash";

// GET /api/admin/trash — 列出所有软删除记录
export async function GET() {
  try {
    const user = await requireSession();
    const data = await getTrashList(user);
    return ok(data);
  } catch (e) {
    return err(e);
  }
}

const restoreSchema = z.object({
  entityType: z.string().min(1),
  id: z.string().min(1),
});

// POST /api/admin/trash — 恢复指定记录
export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = await req.json();
      const input = restoreSchema.parse(body);
      const data = await restoreRecord(user, input.entityType, input.id);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
