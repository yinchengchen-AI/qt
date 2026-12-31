
// 回款列表导出 XLSX
import { exportFileTimestamp } from "@/lib/shared/date-range";
import { runWithRequestContext } from "@/server/http/request-context";
import { err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { listPayments } from "@/server/services/payment";
import { paymentExportQuerySchema } from "@/lib/validators/payment";
import { exportToXlsx, exportMaxRows, attachmentHeader } from "@/server/services/export/excel";
import { METHOD_MAP, PAYMENT_STATUS_MAP } from "@/lib/shared/enum-maps";
import { formatDateTime } from "@/lib/shared/format";

// 与列表共用一份筛选 schema (剥掉分页), 防止两处漂移后导出静默丢条件 (zod 默认 strip 未知键)
const query = paymentExportQuerySchema;

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.EXPORT);
      const url = new URL(req.url);
      const params = query.parse(Object.fromEntries(url.searchParams));
      const { list } = await listPayments(user, {
        page: 1,
        pageSize: exportMaxRows(),
        ...params,
      });
      // 展平关联发票号到行顶层 (正式号可空时回落申请单号), 供 exportToXlsx 按 key: "invoiceNo" 取值
      const rows = list.map((r) => ({ ...r, invoiceNo: r.invoice?.invoiceNo || r.invoice?.applicationNo || "" }));
      const ts = exportFileTimestamp();
      const buf = await exportToXlsx(
        rows as unknown as Record<string, unknown>[],
        [
          { header: "回款号", key: "paymentNo", width: 22 },
          {
            header: "金额",
            key: "amount",
            width: 14,
            formatter: (v) =>
              v != null && v !== "" ? Number(v).toFixed(2) : "",
          },
          {
            header: "收款方式",
            key: "method",
            width: 12,
            formatter: (v) =>
              v ? (METHOD_MAP[v as string] ?? (v as string)) : "",
          },
          {
            header: "到账日",
            key: "receivedAt",
            width: 20,
            formatter: (v) =>
              v ? formatDateTime(v as string) : "",
          },
          { header: "银行流水号", key: "bankRefNo", width: 22 },
          { header: "收款行", key: "bankName", width: 22 },
          { header: "关联发票号", key: "invoiceNo", width: 22 },
          {
            header: "状态",
            key: "status",
            width: 10,
            formatter: (v) =>
              v ? (PAYMENT_STATUS_MAP[v as string] ?? (v as string)) : "",
          },
          { header: "备注", key: "remark", width: 24 },
        ],
      );
      return new Response(new Uint8Array(buf), {
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachmentHeader(`回款列表_${ts}.xlsx`),
          "Cache-Control": "no-store",
        },
      });
    } catch (e) {
      return err(e);
    }
  });
}
