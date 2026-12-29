import { runWithRequestContext } from '@/server/http/request-context';
import { ok, err } from '@/server/http/api';
import { requireSession } from '@/server/auth/session';
import { getTrashRetentionRules } from '@/server/services/admin/trash';

// GET /api/admin/trash/retention-rules — 消息留存规则预览（SYSTEM_DATA.READ）
export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      return ok(await getTrashRetentionRules(user));
    } catch (e) {
      return err(e);
    }
  });
}
