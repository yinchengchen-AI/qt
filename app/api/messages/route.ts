import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { listMessages } from "@/server/services/message";
import { isMessageCategory } from "@/lib/message/categories";

const query = z.object({
  // 兼容老客户端: page/pageSize
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  // 新: cursor 分页; 显式传 ?cursor=(空串) 表示游标首页并返回 nextCursor
  cursor: z.string().max(200).optional(),
  // ?unread=true|false; 保留 undefined = 不过滤(全部),不能折叠成 false
  unread: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === "true" ? true : v === "false" ? false : undefined)),
  // ?types=A,B,C
  types: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined)),
  // ?categories=contract,finance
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
  // ?q=keyword
  q: z.string().min(1).max(100).optional(),
  // ?from=2026-01-01&to=2026-12-31 (ISO 8601)
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  // v0.24.0 回收站: ?includeDeleted=true 切换为查回收站 (deletedAt != null)
  includeDeleted: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === "true" ? true : v === "false" ? false : undefined))
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const params = query.parse(Object.fromEntries(url.searchParams));
      const data = await listMessages(user, {
        page: params.page,
        pageSize: params.pageSize,
        cursor: params.cursor || null,
        cursorMode: url.searchParams.has("cursor"),
        unread: params.unread,
        types: params.types,
        categories: params.categories as never,
        q: params.q ?? null,
        from: params.from ?? null,
        to: params.to ?? null,
        includeDeleted: params.includeDeleted
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
