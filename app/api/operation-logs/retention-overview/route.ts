// 留存治理概览（OPERATION_LOG.READ）——薄壳路由，业务逻辑在 archive service
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { requirePermission } from '@/server/auth/permissions';
import { requireSession } from '@/server/auth/session';
import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { getRetentionOverview } from '@/server/services/system/archive';

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ);
      return ok(await getRetentionOverview(user));
    } catch (e) {
      return err(e);
    }
  });
}
