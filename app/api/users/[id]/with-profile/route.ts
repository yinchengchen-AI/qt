import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getUserFullProfile, updateUserFullProfile } from "@/server/services/employee/profile";
import { userWithProfileUpdateSchema } from "@/lib/validators/user";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const actor = await requireSession();
      const { id } = await params;
      const data = await getUserFullProfile(actor, id);
      return ok({ data });
    } catch (e) {
      return err(e);
    }
  });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const actor = await requireSession();
      const { id } = await params;
      const body = await req.json();
      const input = userWithProfileUpdateSchema.parse(body);
      const data = await updateUserFullProfile(actor, id, input);
      return ok({ data });
    } catch (e) {
      return err(e);
    }
  });
}
