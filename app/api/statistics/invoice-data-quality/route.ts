// 统计模块:发票数据质量异常数据
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { invoiceDataQualityListQuerySchema } from "@/lib/validators/invoice-dq";
import { getInvoiceDataQualityIssues } from "@/server/services/invoice/data-quality";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
      const url = new URL(req.url);
      const parsed = invoiceDataQualityListQuerySchema.parse(Object.fromEntries(url.searchParams));
      const data = await getInvoiceDataQualityIssues(user, {
        issueCode: parsed.issueCode,
        status: parsed.status,
        keyword: parsed.keyword,
        page: parsed.page,
        pageSize: parsed.pageSize
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
