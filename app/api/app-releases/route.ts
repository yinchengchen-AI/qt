import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { listReleases } from "@/server/services/app-release";

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().optional(),
  importantOnly: z.enum(["true", "false"]).optional()
});

// 更新日志为全自动发布(deploy.sh → scripts/release/publish.ts 写库),
// API 只保留只读;不再有手工创建入口。
export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const params = listQuery.parse(Object.fromEntries(url.searchParams));
      const data = await listReleases(user, { ...params, importantOnly: params.importantOnly === "true" });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
