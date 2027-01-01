// 应收账龄分析(扩展版)
//   - 老字段 { buckets, total, rows } 保持, dashboard 不动
//   - 新增 query 参数 basis / customerId / ownerUserId / contractId / buckets / minAmount / page / pageSize / sort
//   - 新增响应字段 summary / byCustomer / byOwner / pagination / basisUsed
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { invoiceAgingQuerySchema } from "@/lib/validators/statistics";
import { getInvoiceAging } from "@/server/services/statistics";
import { businessDayEnd, parseIsoDateOnly } from "@/lib/shared/business-date";

const BUCKET_VALUES = ["0-30", "31-60", "61-90", "90+"] as const;

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const parsed = invoiceAgingQuerySchema.parse(Object.fromEntries(url.searchParams));
      // asOf=YYYY-MM-DD 表示东八区业务日末 23:59:59.999+08:00。
      const asOfParts = parsed.asOf ? parseIsoDateOnly(parsed.asOf) : null;
      const asOf = asOfParts ? businessDayEnd(asOfParts.year, asOfParts.month, asOfParts.day) : undefined;
      const buckets = parsed.buckets
        ? parsed.buckets.split(",").map((s) => s.trim()).filter((s): s is (typeof BUCKET_VALUES)[number] =>
            (BUCKET_VALUES as readonly string[]).includes(s)
          )
        : undefined;
      const data = await getInvoiceAging(user, {
        basis: parsed.basis,
        customerId: parsed.customerId,
        ownerUserId: parsed.ownerUserId,
        contractId: parsed.contractId,
        buckets,
        minAmount: parsed.minAmount,
        page: parsed.page,
        pageSize: parsed.pageSize,
        sort: parsed.sort,
        asOf,
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
