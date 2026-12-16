// GET /api/messages/archive
// v0.24.0 用户侧归档: 列出当前用户 receiverUserId = self 的归档消息(MessageArchive)
import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { listUserArchive } from "@/server/services/message";
import { isMessageCategory } from "@/lib/message-categories";

const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  types: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined)),
  categories: z
    .string()
    .optional()
    .transform((v) =>
      v
        ? v
            .split(",")
            .map((s) => s.trim())
            .filter((s) => isMessageCategory(s))
        : undefined
    ),
  q: z.string().min(1).max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional()
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const params = query.parse(Object.fromEntries(url.searchParams));
      const data = await listUserArchive(user, {
        page: params.page,
        pageSize: params.pageSize,
        types: params.types,
        categories: params.categories as never,
        q: params.q ?? null,
        from: params.from ?? null,
        to: params.to ?? null
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
