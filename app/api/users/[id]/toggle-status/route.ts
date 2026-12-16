import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { toggleStatus } from "@/server/services/admin/user";
import { userToggleStatusSchema } from "@/lib/validators/user";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const body = await req.json();
      const { status } = userToggleStatusSchema.parse(body);
      const data = await toggleStatus(user, id, status);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
