// 客户维度的账龄分布(供账龄页"按客户"tab)
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { agingByCustomerQuerySchema } from "@/lib/validators/statistics";
import { getAgingByCustomer } from "@/server/services/statistics";
import { businessDayEnd, parseIsoDateOnly } from "@/lib/shared/business-date";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = agingByCustomerQuerySchema.parse(Object.fromEntries(url.searchParams));
      // asOf=YYYY-MM-DD 表示东八区业务日末 23:59:59.999+08:00。
      const asOfParts = parsed.asOf ? parseIsoDateOnly(parsed.asOf) : null;
      const asOf = asOfParts ? businessDayEnd(asOfParts.year, asOfParts.month, asOfParts.day) : undefined;
      const data = await getAgingByCustomer(user, {
        basis: parsed.basis,
        limit: parsed.limit,
        minAmount: parsed.minAmount,
        asOf,
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
