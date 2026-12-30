// 一键解锁登录账号（OPERATION_LOG.UPDATE）——薄壳路由，业务逻辑在 security-audit service
import { z } from 'zod';
import { ok, err } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { unlockAccount } from '@/server/services/admin/security-audit';

const bodySchema = z.object({
  userId: z.string().min(1).max(64),
  clearIpLimit: z.boolean().optional(),
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = bodySchema.parse(await req.json().catch(() => ({})));
      return ok(await unlockAccount(user, body));
    } catch (e) {
      return err(e);
    }
  });
}
