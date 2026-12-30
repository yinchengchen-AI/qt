import { z } from 'zod';
import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { listAdminAiTasks } from '@/server/services/ai/admin-tasks';

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'STALLED']).optional(),
  bucket: z.enum(['pendingNow', 'pendingRetry']).optional(),
  kind: z.enum(['CONTRACT_PREFILL', 'CONTRACT_REVIEW']).optional(),
  userKeyword: z.string().trim().max(100).optional(),
  keyword: z.string().trim().max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const p = querySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      return ok(
        await listAdminAiTasks(user, {
          page: p.page,
          pageSize: p.pageSize,
          ...(p.status !== undefined ? { status: p.status } : {}),
          ...(p.bucket !== undefined ? { bucket: p.bucket } : {}),
          ...(p.kind !== undefined ? { kind: p.kind } : {}),
          ...(p.userKeyword ? { userKeyword: p.userKeyword } : {}),
          ...(p.keyword ? { keyword: p.keyword } : {}),
          ...(p.from !== undefined ? { from: new Date(p.from) } : {}),
          ...(p.to !== undefined ? { to: new Date(p.to) } : {}),
        }),
      );
    } catch (e) {
      return err(e);
    }
  });
}
