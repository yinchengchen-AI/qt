import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { getTrashList, restoreRecord } from "@/server/services/admin/trash";

const listQuerySchema = z.object({
  entityType: z.enum(["Customer", "Contract", "Attachment", "Announcement"]).optional(),
  keyword: z.string().trim().max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

// GET /api/admin/trash — 列出所有软删除记录
export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const params = listQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      const data = await getTrashList(user, {
        entityType: params.entityType,
        keyword: params.keyword ? params.keyword : undefined,
        from: params.from ? new Date(params.from) : undefined,
        to: params.to ? new Date(params.to) : undefined,
        page: params.page,
        pageSize: params.pageSize,
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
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
