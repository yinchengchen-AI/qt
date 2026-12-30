// 归档批次分页查询（OPERATION_LOG.READ）——薄壳路由，业务逻辑在 archive service
import { z } from 'zod';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { requirePermission } from '@/server/auth/permissions';
import { requireSession } from '@/server/auth/session';
import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { listArchiveBatches } from '@/server/services/system/archive';

const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ);
      const p = query.parse(Object.fromEntries(new URL(req.url).searchParams));
      return ok(await listArchiveBatches(user, { page: p.page, pageSize: p.pageSize }));
    } catch (e) {
      return err(e);
    }
  });
}
