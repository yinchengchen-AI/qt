import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { batchMutate } from "@/server/services/message";

const body = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(200),
  // v0.24.0: delete 改为软删到回收站; 新增 restore (从回收站恢复) / purge (硬删)
  action: z.enum(["markRead", "delete", "restore", "purge"])
});

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const json = await req.json().catch(() => ({}));
      const input = body.parse(json);
      const data = await batchMutate(user, input);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
