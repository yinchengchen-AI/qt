import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { listDunningNotes, createDunningNote } from "@/server/services/invoice";
import { dunningCreateSchema } from "@/lib/validators/dunning";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
      const { id } = await params;
      const data = await listDunningNotes(user, id);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.CREATE);
      const { id } = await params;
      const input = dunningCreateSchema.parse(await req.json().catch(() => ({})));
      const data = await createDunningNote(user, id, input);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
