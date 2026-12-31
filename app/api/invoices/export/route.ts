
// 发票列表导出 XLSX
import { invoiceListQuerySchema } from "@/lib/validators/invoice";
import { exportFileTimestamp } from "@/lib/shared/date-range";
import { runWithRequestContext } from "@/server/http/request-context";
import { err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { listInvoices } from "@/server/services/invoice";
import { exportToXlsx, exportMaxRows, attachmentHeader } from "@/server/services/export/excel";
import { INVOICE_EXPORT_COLUMNS } from "@/server/services/invoice/export-columns";

const query = invoiceListQuerySchema.omit({ page: true, pageSize: true });

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.EXPORT);
      const url = new URL(req.url);
      const params = query.parse(Object.fromEntries(url.searchParams));
      const { list } = await listInvoices(user, {
        page: 1,
        pageSize: exportMaxRows(),
        ...params,
      });
      const ts = exportFileTimestamp();
      const buf = await exportToXlsx(
        list as unknown as Record<string, unknown>[],
        INVOICE_EXPORT_COLUMNS,
      );
      return new Response(new Uint8Array(buf), {
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachmentHeader(`开票列表_${ts}.xlsx`),
          "Cache-Control": "no-store",
        },
      });
    } catch (e) {
      return err(e);
    }
  });
}
