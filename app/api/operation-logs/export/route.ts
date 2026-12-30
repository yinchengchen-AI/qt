import { requirePermission } from "@/server/auth/permissions";
import {
  z } from "zod";
import { err } from "@/server/http/api";
import { exportFileTimestamp } from "@/lib/shared/date-range";
import { attachmentHeader,
  exportMaxRows,
  exportToXlsx } from "@/server/services/export/excel";
import { formatDateTime } from "@/lib/shared/format";
import { fieldLabel } from "@/lib/operation-log/format";
import { ACTION,
  RESOURCE
} from "@/lib/shared/permissions";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { listOperationLogs } from "@/server/services/admin/operation-log";

const query = z.object({
  entity: z.string().optional(),
  action: z.string().optional(),
  actorId: z.string().optional(),
  entityId: z.string().optional(),
  ip: z.string().optional(),
  status: z.enum(["SUCCESS", "FAILURE"]).optional(),
  keyword: z.string().trim().min(1).max(100).optional(),
  dictCategory: z.string().trim().min(1).max(60).optional(),
  requestId: z.string().trim().min(1).max(100).optional(),
  preset: z.enum(["all", "failure", "auth", "delete", "role", "dict"]).optional(),
  sortBy: z.enum(["at", "action", "entity"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

function diffExport(diff: unknown) {
  if (!diff || typeof diff !== "object") {
    return { changeCount: 0, changeFields: "", beforeJson: "", afterJson: "" };
  }
  const value = diff as { before?: unknown; after?: unknown };
  const before = value.before && typeof value.before === "object"
    ? value.before as Record<string, unknown>
    : {};
  const after = value.after && typeof value.after === "object"
    ? value.after as Record<string, unknown>
    : {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed = Array.from(keys).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  return {
    changeCount: changed.length,
    changeFields: changed.map(fieldLabel).join(", "),
    beforeJson: JSON.stringify(before),
    afterJson: JSON.stringify(after),
  };
}

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.EXPORT);
      const parsed = query.parse(Object.fromEntries(new URL(req.url).searchParams));
      const { from: fromRaw, to: toRaw, ...filters } = parsed;
      const from = fromRaw ? new Date(fromRaw) : undefined;
      const to = toRaw ? new Date(toRaw) : undefined;
      const { list } = await listOperationLogs(user, {
        page: 1,
        pageSize: exportMaxRows(),
        ...filters,
        ...(from && !Number.isNaN(from.getTime()) ? { from } : {}),
        ...(to && !Number.isNaN(to.getTime()) ? { to } : {}),
      });
      const rows = list.map((log) => ({
        ...log,
        actorName: log.actor?.name ?? log.actorId,
        employeeNo: log.actor?.employeeNo ?? "",
        ...diffExport(log.diff),
      }));
      const buffer = await exportToXlsx(
        rows as unknown as Record<string, unknown>[],
        [
          {
            header: "时间",
            key: "at",
            width: 20,
            formatter: (value) => formatDateTime(value as string),
          },
          {
            header: "结果",
            key: "status",
            width: 10,
            formatter: (value) => value === "SUCCESS" ? "成功" : "失败",
          },
          { header: "操作人", key: "actorName", width: 16 },
          { header: "员工编号", key: "employeeNo", width: 14 },
          { header: "动作", key: "action", width: 28 },
          { header: "对象", key: "entityLabel", width: 14 },
          { header: "对象标识", key: "entityDisplay", width: 32 },
          { header: "对象 ID", key: "entityId", width: 28 },
          { header: "客户端 IP", key: "ip", width: 18 },
          { header: "请求方法", key: "method", width: 12 },
          { header: "请求路径", key: "path", width: 40 },
          { header: "请求 ID", key: "requestId", width: 28 },
          { header: "User-Agent", key: "userAgent", width: 50 },
          { header: "失败原因", key: "errorMessage", width: 40 },
          { header: "变更字段数", key: "changeCount", width: 14 },
          { header: "变更字段列表", key: "changeFields", width: 36 },
          { header: "变更前 JSON", key: "beforeJson", width: 60 },
          { header: "变更后 JSON", key: "afterJson", width: 60 },
        ],
      );
      return new Response(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachmentHeader(`操作日志_${exportFileTimestamp()}.xlsx`),
          "Cache-Control": "no-store",
        },
      });
    } catch (error) {
      return err(error);
    }
  });
}
