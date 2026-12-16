// GET /api/admin/messages-archive
// v0.24.0: 统一管理视图 - 归档 (MessageArchive) 或 回收站 (Message.deletedAt != null)
//   ?mode=archive (默认) | recycle
import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { listArchivedMessages } from "@/server/services/message";

const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  receiverUserId: z.string().min(1).max(64).optional(),
  // archive mode
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  // recycle mode
  deletedBefore: z.string().datetime().optional(),
  deletedAfter: z.string().datetime().optional(),
  // shared
  types: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined)),
  q: z.string().min(1).max(100).optional(),
  mode: z.enum(["archive", "recycle"]).default("archive")
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const params = query.parse(Object.fromEntries(url.searchParams));
      const data = await listArchivedMessages(user, {
        page: params.page,
        pageSize: params.pageSize,
        receiverUserId: params.receiverUserId,
        month: params.month,
        types: params.types,
        q: params.q,
        mode: params.mode,
        deletedBefore: params.deletedBefore,
        deletedAfter: params.deletedAfter
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
