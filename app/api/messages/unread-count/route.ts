import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { countUnreadMessages } from "@/server/services/message";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const data = await countUnreadMessages(user);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
