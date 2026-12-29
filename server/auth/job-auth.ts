import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION, type Resource, type Action } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

/**
 * 定时任务双通道鉴权：
 * 1) 携带有效 CRON_SECRET（Authorization: Bearer 或 x-cron-secret）→ cron 通道；
 * 2) 否则要求登录 session，并校验指定权限（默认 SYSTEM_OPS.UPDATE）。
 */
export async function assertCronOrPermission(
  req: Request,
  permission?: { resource: Resource; action: Action }
): Promise<{ via: "cron" } | { via: "session"; user: SessionUser }> {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    if (
      req.headers.get("authorization") === `Bearer ${secret}` ||
      req.headers.get("x-cron-secret") === secret
    ) {
      return { via: "cron" };
    }
  }
  const user = await requireSession();
  const perm = permission ?? { resource: RESOURCE.SYSTEM_OPS, action: ACTION.UPDATE };
  requirePermission(user.roleCode, perm.resource, perm.action);
  return { via: "session", user };
}
