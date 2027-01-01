import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { paymentAllocationsSchema } from "@/lib/validators/payment";
import { replacePaymentAllocations } from "@/server/services/payment/allocation-service";
import { getPayment } from "@/server/services/payment";
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.UPDATE);
      const { id } = await params;
      const input = paymentAllocationsSchema.parse(await req.json().catch(() => ({})));
      await replacePaymentAllocations(user, id, input.allocations);
      const detail = await getPayment(user, id);
      return ok(detail);
    } catch (e) {
      return err(e);
    }
  });
}
