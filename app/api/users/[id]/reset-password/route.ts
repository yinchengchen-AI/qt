import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { resetPassword } from "@/server/services/admin/user";
import { userResetPasswordSchema } from "@/lib/validators/user";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const body = await req.json();
      const { password } = userResetPasswordSchema.parse(body);
      await resetPassword(user, id, password);
      return ok({ ok: true });
    } catch (e) {
      return err(e);
    }
  });
}
