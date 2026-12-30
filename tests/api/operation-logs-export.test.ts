import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/operation-logs/export/route";
import { _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import type { OperationLogPage } from "@/server/services/admin/operation-log";

const listOperationLogsMock = vi.hoisted(() => vi.fn());
const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));

vi.mock("@/server/auth/session", () => ({
  requireSession: async (): Promise<SessionUser> => sessionHolder.actor!,
}));

vi.mock("@/server/services/admin/operation-log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/services/admin/operation-log")>();
  return { ...actual, listOperationLogs: listOperationLogsMock };
});

const actor = (roleCode: SessionUser["roleCode"]): SessionUser => ({
  id: roleCode.toLowerCase(),
  name: roleCode,
  employeeNo: roleCode,
  email: `${roleCode}@example.com`,
  roleCode,
  permissions: [],
});

const operationLogPage: OperationLogPage = {
  list: [
    {
      id: "log-1",
      actorId: "user-1",
      actor: {
        id: "user-1",
        name: "张三",
        employeeNo: "A001",
        email: "zhangsan@example.com",
        isSystem: false,
      },
      action: "CUSTOMER_UPDATE",
      entity: "Customer",
      entityId: "customer-1",
      diff: {
        before: { name: "旧名称", status: "ACTIVE", remark: "不变" },
        after: { name: "新名称", status: "INACTIVE", remark: "不变" },
      },
      ip: "127.0.0.1",
      userAgent: "Mozilla/5.0",
      requestId: "request-1",
      method: "PATCH",
      path: "/api/customers/customer-1",
      status: "FAILURE",
      errorMessage: "保存失败",
      at: new Date(2026, 5, 9, 17, 30).toISOString(),
      entityLabel: "客户",
      entityHref: "/customers/customer-1",
      entityDisplay: "C001 测试客户",
    },
  ],
  total: 1,
  page: 1,
  pageSize: 5000,
};

beforeEach(() => {
  _resetRuntimePermissionsForTests();
  vi.stubEnv("EXPORT_MAX_ROWS", "5000");
  sessionHolder.actor = actor("ADMIN");
  listOperationLogsMock.mockReset();
  listOperationLogsMock.mockResolvedValue(operationLogPage);
});

afterEach(() => {
  vi.unstubAllEnvs();
  _resetRuntimePermissionsForTests();
});

describe("操作日志 Excel 导出", () => {
  it("按当前筛选和排序导出完整审计及字段差异列", async () => {
    const response = await GET(new Request(
      "http://localhost/api/operation-logs/export?entity=Customer&action=CUSTOMER_UPDATE&actorId=user-1&entityId=customer-1&ip=127.0.0.1&status=FAILURE&keyword=%E6%B5%8B%E8%AF%95&sortBy=action&sortOrder=asc&from=2026-06-01T00%3A00%3A00.000Z&to=2026-06-30T23%3A59%3A59.000Z&page=4&pageSize=1",
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(response.headers.get("Content-Disposition")).toContain(".xlsx");
    expect(response.headers.get("Content-Disposition")).toContain(
      encodeURIComponent("操作日志_"),
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(listOperationLogsMock).toHaveBeenCalledWith(sessionHolder.actor, {
      page: 1,
      pageSize: 5000,
      entity: "Customer",
      action: "CUSTOMER_UPDATE",
      actorId: "user-1",
      entityId: "customer-1",
      ip: "127.0.0.1",
      status: "FAILURE",
      keyword: "测试",
      sortBy: "action",
      sortOrder: "asc",
      from: new Date("2026-06-01T00:00:00.000Z"),
      to: new Date("2026-06-30T23:59:59.000Z"),
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    const worksheet = workbook.getWorksheet("Sheet1")!;
    const headers = worksheet.getRow(1).values as ExcelJS.CellValue[];
    expect(headers.slice(1)).toEqual([
      "时间",
      "结果",
      "操作人",
      "员工编号",
      "动作",
      "对象",
      "对象标识",
      "对象 ID",
      "客户端 IP",
      "请求方法",
      "请求路径",
      "请求 ID",
      "User-Agent",
      "失败原因",
      "变更字段数",
      "变更字段列表",
      "变更前 JSON",
      "变更后 JSON",
    ]);
    const row = worksheet.getRow(2);
    expect(Array.from({ length: 18 }, (_, index) => row.getCell(index + 1).text)).toEqual([
      "2026-06-09 17:30",
      "失败",
      "张三",
      "A001",
      "CUSTOMER_UPDATE",
      "客户",
      "C001 测试客户",
      "customer-1",
      "127.0.0.1",
      "PATCH",
      "/api/customers/customer-1",
      "request-1",
      "Mozilla/5.0",
      "保存失败",
      "2",
      "名称, 状态",
      '{"name":"旧名称","status":"ACTIVE","remark":"不变"}',
      '{"name":"新名称","status":"INACTIVE","remark":"不变"}',
    ]);
  });

  it("拒绝没有操作日志 EXPORT 权限的角色", async () => {
    sessionHolder.actor = actor("SALES");

    const response = await GET(new Request("http://localhost/api/operation-logs/export"));

    expect(response.status).toBe(403);
    expect(listOperationLogsMock).not.toHaveBeenCalled();
  });

  it("透传 preset / requestId / dictCategory 筛选参数且不重复定义字段", async () => {
    const response = await GET(new Request(
      "http://localhost/api/operation-logs/export?preset=failure&requestId=req-export-1&dictCategory=SERVICE_TYPE",
    ));

    expect(response.status).toBe(200);
    expect(listOperationLogsMock).toHaveBeenCalledTimes(1);
    expect(listOperationLogsMock).toHaveBeenCalledWith(sessionHolder.actor, expect.objectContaining({
      preset: "failure",
      requestId: "req-export-1",
      dictCategory: "SERVICE_TYPE",
    }));
  });
});
