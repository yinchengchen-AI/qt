// 安全审计概览（OPERATION_LOG.READ）——薄壳路由，默认查询最近 7 天
import { z } from 'zod';
import { ok, err } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { getSecuritySummary } from '@/server/services/admin/security-audit';

const query = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const SEVEN_DAYS_MS = 7 * 86_400_000;

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const sp = Object.fromEntries(new URL(req.url).searchParams);
      const p = query.parse(sp);
      const to = p.to ? new Date(p.to) : new Date();
      const from = p.from ? new Date(p.from) : new Date(to.getTime() - SEVEN_DAYS_MS);
      return ok(await getSecuritySummary(user, { from, to }));
    } catch (e) {
      return err(e);
    }
  });
}
