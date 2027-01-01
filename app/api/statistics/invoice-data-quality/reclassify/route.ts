import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { invoiceDqReclassifySchema } from "@/lib/validators/invoice-dq";
import { runInvoiceDqReclassify } from "@/server/services/invoice/data-quality";

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.UPDATE);
      const input = invoiceDqReclassifySchema.parse(await req.json().catch(() => ({})));
      const data = await runInvoiceDqReclassify(user, { apply: input.apply });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
