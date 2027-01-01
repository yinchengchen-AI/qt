// 业务人员(合同 owner)维度的账龄分布
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { agingByOwnerQuerySchema } from "@/lib/validators/statistics";
import { getAgingByOwner } from "@/server/services/statistics";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = agingByOwnerQuerySchema.parse(Object.fromEntries(url.searchParams));
      const data = await getAgingByOwner(user, { basis: parsed.basis, limit: parsed.limit });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
