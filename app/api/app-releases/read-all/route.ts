// 当前用户全部标为已读;权限 APP_RELEASE.READ 在 service 内校验。
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { markAllReleasesRead } from "@/server/services/app-release";

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const data = await markAllReleasesRead(user);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
