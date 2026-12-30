// 立即执行一次日志归档清理（OPERATION_LOG.UPDATE）——手动触发 audit-log-archive
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { requirePermission } from '@/server/auth/permissions';
import { requireSession } from '@/server/auth/session';
import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { executeJob } from '@/server/services/system/jobs';

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.UPDATE);
      const r = await executeJob({
        code: 'audit-log-archive',
        triggerType: 'MANUAL',
        actorId: user.id,
        force: true,
      });
      return ok({ jobRun: r.jobRun });
    } catch (e) {
      return err(e);
    }
  });
}
