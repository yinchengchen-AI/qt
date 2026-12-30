import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { retryAdminAiTask } from '@/server/services/ai/admin-tasks';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      return ok(await retryAdminAiTask(user, id));
    } catch (e) {
      return err(e);
    }
  });
}
