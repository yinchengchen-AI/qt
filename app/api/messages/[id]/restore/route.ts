// POST /api/messages/[id]/restore
// v0.24.0: 从回收站恢复一条消息 (owner)
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { restoreMessage } from "@/server/services/message";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const data = await restoreMessage(user, id);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
