import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ACTION, RESOURCE, _resetRuntimePermissionsForTests, setRuntimePermissions } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const listOperationLogsMock = vi.hoisted(() => vi.fn());

vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => ({
    id: "ops-1",
    employeeNo: "OPS001",
    name: "Ops",
    email: "ops@example.com",
    roleCode: "OPS",
    permissions: [],
  }) satisfies SessionUser),
}));

vi.mock("@/server/services/admin/operation-log", () => ({
  listOperationLogs: listOperationLogsMock,
}));

import { GET } from "@/app/api/operation-logs/route";

describe("GET /api/operation-logs 查询参数透传", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    setRuntimePermissions("OPS", [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    listOperationLogsMock.mockReset();
    listOperationLogsMock.mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20 });
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it("把 requestId / preset / dictCategory 透传给 listOperationLogs", async () => {
    const res = await GET(new Request(
      "http://localhost/api/operation-logs?requestId=req-42&preset=auth&dictCategory=SERVICE_TYPE",
    ));

    expect(res.status).toBe(200);
    expect(listOperationLogsMock).toHaveBeenCalledTimes(1);
    expect(listOperationLogsMock).toHaveBeenCalledWith(
      expect.objectContaining({ roleCode: "OPS" }),
      expect.objectContaining({
        page: 1,
        pageSize: 20,
        requestId: "req-42",
        preset: "auth",
        dictCategory: "SERVICE_TYPE",
      }),
    );
  });

  it("拒绝非法 preset 枚举值", async () => {
    const res = await GET(new Request("http://localhost/api/operation-logs?preset=bogus"));

    expect(res.status).toBe(400);
    expect(listOperationLogsMock).not.toHaveBeenCalled();
  });
});
