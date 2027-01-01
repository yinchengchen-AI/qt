// 未开票合同预警(账龄页"未开票合同"tab)
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { uninvoicedContractsQuerySchema } from "@/lib/validators/statistics";
import { getUninvoicedContracts } from "@/server/services/statistics";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = uninvoicedContractsQuerySchema.parse(Object.fromEntries(url.searchParams));
      const data = await getUninvoicedContracts(user, {
        thresholdDays: parsed.thresholdDays,
        limit: parsed.limit,
        customerId: parsed.customerId,
        ownerUserId: parsed.ownerUserId,
        contractId: parsed.contractId,
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
