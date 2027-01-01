// 客户维度的账龄分布(供账龄页"按客户"tab)
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { agingByCustomerQuerySchema } from "@/lib/validators/statistics";
import { getAgingByCustomer } from "@/server/services/statistics";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = agingByCustomerQuerySchema.parse(Object.fromEntries(url.searchParams));
      const data = await getAgingByCustomer(user, {
        basis: parsed.basis,
        limit: parsed.limit,
        minAmount: parsed.minAmount
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
