// 单条更新日志只读阅读统计;权限 APP_RELEASE.UPDATE(默认 ADMIN)在 service 内校验。
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getReleaseReadStats } from "@/server/services/app-release";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const data = await getReleaseReadStats(user, id);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
