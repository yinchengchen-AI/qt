// POST /api/messages/[id]/purge
// v0.24.0: 硬删一条已软删的消息 (owner), 跳过 30 天等
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { purgeMessage } from "@/server/services/message";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const data = await purgeMessage(user, id);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
