import { z } from 'zod';
import { runWithRequestContext } from '@/server/http/request-context';
import { ok, err } from '@/server/http/api';
import { requireSession } from '@/server/auth/session';
import { requirePermission } from '@/server/auth/permissions';
import { RESOURCE, ACTION } from '@/lib/shared/permissions';
import { executeJob } from '@/server/services/system/jobs';

const bodySchema = z.object({
  task: z.enum(['message-archive', 'message-recycle-purge']),
});

// POST /api/admin/trash/run-maintenance — 手动触发消息归档/回收清除任务（SYSTEM_DATA.UPDATE）
export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = await req.json().catch(() => ({}));
      const input = bodySchema.parse(body);
      requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE);
      const r = await executeJob({
        code: input.task,
        triggerType: 'MANUAL',
        actorId: user.id,
        force: true,
      });
      return ok({ jobRun: r.jobRun, skipped: r.skipped, reason: r.reason ?? null });
    } catch (e) {
      return err(e);
    }
  });
}
