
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
import {
  INVOICE_TYPE_MAP,
  TITLE_TYPE_MAP,
  INVOICE_STATUS_MAP,
} from "@/lib/shared/enum-maps";
import { formatDate } from "@/lib/shared/format";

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
        // 正式号可空: 未开票发票导出申请单号
        list.map((r) => ({ ...r, invoiceNo: r.invoiceNo ?? r.applicationNo })) as unknown as Record<string, unknown>[],
        [
          { header: "发票号", key: "invoiceNo", width: 22 },
          { header: "客户", key: "customerName", width: 24 },
          { header: "合同号", key: "contractNo", width: 22 },
          {
            header: "发票类型",
            key: "invoiceType",
            width: 16,
            formatter: (v) =>
              v ? (INVOICE_TYPE_MAP[v as string] ?? (v as string)) : "",
          },
          {
            header: "含税金额",
            key: "amount",
            width: 14,
            formatter: (v) =>
              v != null && v !== "" ? Number(v).toFixed(2) : "",
          },
          {
            header: "税率",
            key: "taxRate",
            width: 10,
            formatter: (v) =>
              v != null && v !== "" ? (Number(v) * 100).toFixed(2) + "%" : "",
          },
          {
            header: "税额",
            key: "taxAmount",
            width: 14,
            formatter: (v) =>
              v != null && v !== "" ? Number(v).toFixed(2) : "",
          },
          {
            header: "不含税金额",
            key: "amountExcludingTax",
            width: 14,
            formatter: (v) =>
              v != null && v !== "" ? Number(v).toFixed(2) : "",
          },
          {
            header: "抬头类型",
            key: "titleType",
            width: 10,
            formatter: (v) =>
              v ? (TITLE_TYPE_MAP[v as string] ?? (v as string)) : "",
          },
          { header: "抬头名称", key: "titleName", width: 24 },
          { header: "税号", key: "taxNo", width: 22 },
          {
            header: "申请日",
            key: "applyDate",
            width: 14,
            formatter: (v) =>
              v ? formatDate(v as string) : "",
          },
          {
            header: "实际开票日",
            key: "actualIssueDate",
            width: 14,
            formatter: (v) =>
              v ? formatDate(v as string) : "",
          },
          {
            header: "状态",
            key: "status",
            width: 10,
            formatter: (v) =>
              v ? (INVOICE_STATUS_MAP[v as string] ?? (v as string)) : "",
          },
        ],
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
