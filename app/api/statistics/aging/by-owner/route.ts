// 业务人员(合同 owner)维度的账龄分布
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { agingByOwnerQuerySchema } from "@/lib/validators/statistics";
import { getAgingByOwner } from "@/server/services/statistics";
import { businessDayEnd, parseIsoDateOnly } from "@/lib/shared/business-date";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = agingByOwnerQuerySchema.parse(Object.fromEntries(url.searchParams));
      // asOf=YYYY-MM-DD 表示东八区业务日末 23:59:59.999+08:00。
      const asOfParts = parsed.asOf ? parseIsoDateOnly(parsed.asOf) : null;
      const asOf = asOfParts ? businessDayEnd(asOfParts.year, asOfParts.month, asOfParts.day) : undefined;
      const data = await getAgingByOwner(user, {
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
