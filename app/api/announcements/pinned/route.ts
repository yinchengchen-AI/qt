import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { listPinnedAnnouncements } from "@/server/services/message/announcement";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const list = await listPinnedAnnouncements(user);
      return ok({ list });
    } catch (e) {
      return err(e);
    }
  });
}
