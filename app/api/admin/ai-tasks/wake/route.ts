import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { wakeAiQueue } from '@/server/services/ai/admin-tasks';

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      return ok(await wakeAiQueue(user));
    } catch (e) {
      return err(e);
    }
  });
}
