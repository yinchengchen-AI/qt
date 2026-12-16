import { NextRequest } from "next/server";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { ok, err } from "@/server/http/api";
import { kickUserSessions } from "@/server/services/admin/user";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      // 强 ADMIN 才能踢 (与 USER.UPDATE 同源, 不用单加权限)
      requirePermission(user.roleCode, RESOURCE.USER, ACTION.UPDATE);
      const { id } = await ctx.params;
      const data = await kickUserSessions(user, id);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
