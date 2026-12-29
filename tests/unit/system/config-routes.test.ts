import { describe, it, expect, vi, beforeEach } from "vitest";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import type { ConfigItemView } from "@/server/services/system/config";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  listConfigsByScope: vi.fn(),
  writeConfigOverrides: vi.fn(),
  resetConfigOverrides: vi.fn(),
}));

vi.mock("@/server/auth/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/server/services/system/config", () => ({
  listConfigsByScope: mocks.listConfigsByScope,
  writeConfigOverrides: mocks.writeConfigOverrides,
  resetConfigOverrides: mocks.resetConfigOverrides,
}));

import { GET, PUT } from "@/app/api/system/config/route";
import { POST as resetPOST } from "@/app/api/system/config/reset/route";

const USER: SessionUser = {
  id: "u-admin",
  employeeNo: "admin",
  name: "管理员",
  email: "admin@example.com",
  roleCode: "ADMIN",
  permissions: [],
};

const SAMPLE_ITEM: ConfigItemView = {
  key: "invoice.overdueRemindDays",
  scope: "system",
  group: "业务提醒",
  label: "发票逾期提醒天数",
  description: "发票开具超过 N 天未足额回款时触发逾期提醒",
  valueType: "number",
  unit: "天",
  currentValue: 30,
  defaultValue: 30,
  source: "default",
  updatedAt: null,
  updatedByName: null,
};

function jsonReq(method: string, url: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("/api/system/config 参数读写与重置路由", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSession.mockReset();
    mocks.requireSession.mockResolvedValue(USER);
    mocks.listConfigsByScope.mockReset();
    mocks.listConfigsByScope.mockResolvedValue([SAMPLE_ITEM]);
    mocks.writeConfigOverrides.mockReset();
    mocks.writeConfigOverrides.mockResolvedValue({ updatedKeys: ["invoice.overdueRemindDays"] });
    mocks.resetConfigOverrides.mockReset();
    mocks.resetConfigOverrides.mockResolvedValue({ resetKeys: ["invoice.overdueRemindDays"] });
  });

  it("GET 按合法 scope 透传用户与 scope，直接返回 { code: 0, data }", async () => {
    for (const scope of ["system", "ai", "operationLog"] as const) {
      const res = await GET(new Request(`http://x/api/system/config?scope=${scope}`));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ code: 0, data: [SAMPLE_ITEM] });
      expect(body.data).not.toHaveProperty("data");
    }
    expect(mocks.listConfigsByScope).toHaveBeenCalledTimes(3);
    expect(mocks.listConfigsByScope).toHaveBeenNthCalledWith(1, USER, "system");
    expect(mocks.listConfigsByScope).toHaveBeenNthCalledWith(2, USER, "ai");
    expect(mocks.listConfigsByScope).toHaveBeenNthCalledWith(3, USER, "operationLog");
  });

  it("GET 非法或缺失 scope 返回 400 且不调用 service", async () => {
    for (const url of [
      "http://x/api/system/config?scope=bogus",
      "http://x/api/system/config?scope=",
      "http://x/api/system/config",
    ]) {
      const res = await GET(new Request(url));
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe(400);
      expect(body.errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    expect(mocks.listConfigsByScope).not.toHaveBeenCalled();
  });

  it("GET 未登录返回 401；service 抛 403 ApiError 原样映射", async () => {
    mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401));
    const unauth = await GET(new Request("http://x/api/system/config?scope=system"));
    expect(unauth.status).toBe(401);
    expect((await unauth.json()).errorCode).toBe(ERROR_CODES.UNAUTHORIZED);
    expect(mocks.listConfigsByScope).not.toHaveBeenCalled();

    mocks.listConfigsByScope.mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, "无权限查看该组系统参数", 403));
    const forbidden = await GET(new Request("http://x/api/system/config?scope=ai"));
    expect(forbidden.status).toBe(403);
    const body = await forbidden.json();
    expect(body).toMatchObject({ code: 403, errorCode: ERROR_CODES.FORBIDDEN, message: "无权限查看该组系统参数" });
  });

  it("PUT 校验非空 values 对象后透传给 writeConfigOverrides 并返回 ok(data)", async () => {
    const values = { "invoice.overdueRemindDays": 45, "ai.budgetMode": "WARN" };
    mocks.writeConfigOverrides.mockResolvedValueOnce({ updatedKeys: Object.keys(values) });
    const res = await PUT(jsonReq("PUT", "http://x/api/system/config", { values }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, data: { updatedKeys: Object.keys(values) } });
    expect(mocks.writeConfigOverrides).toHaveBeenCalledTimes(1);
    expect(mocks.writeConfigOverrides).toHaveBeenCalledWith(USER, values);
  });

  it("PUT 拒绝空 values、空对象、非对象 values、非 JSON 请求体，不调用 service", async () => {
    for (const bad of [{}, { values: {} }, { values: null }, { values: "x" }, { values: [] }, "plain", 123]) {
      const res = await PUT(jsonReq("PUT", "http://x/api/system/config", bad));
      expect(res.status).toBe(400);
      expect((await res.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    const nonJson = await PUT(
      new Request("http://x/api/system/config", { method: "PUT", body: "not-json", headers: { "content-type": "application/json" } })
    );
    expect(nonJson.status).toBe(400);
    expect(mocks.writeConfigOverrides).not.toHaveBeenCalled();
  });

  it("PUT 未登录 401；service 跨字段校验 400 与权限 403 原样映射", async () => {
    mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401));
    expect((await PUT(jsonReq("PUT", "http://x/api/system/config", { values: { a: 1 } }))).status).toBe(401);
    expect(mocks.writeConfigOverrides).not.toHaveBeenCalled();

    mocks.writeConfigOverrides.mockRejectedValueOnce(
      new ApiError(ERROR_CODES.VALIDATION_FAILED, "开启预算硬拦截前必须设置大于 0 的月度预算金额", 400)
    );
    const badCrossField = await PUT(jsonReq("PUT", "http://x/api/system/config", { values: { "ai.budgetMode": "BLOCK" } }));
    expect(badCrossField.status).toBe(400);
    expect((await badCrossField.json()).message).toBe("开启预算硬拦截前必须设置大于 0 的月度预算金额");

    mocks.writeConfigOverrides.mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, "无权限修改参数", 403));
    const denied = await PUT(jsonReq("PUT", "http://x/api/system/config", { values: { "ai.enabled": true } }));
    expect(denied.status).toBe(403);
    expect((await denied.json()).errorCode).toBe(ERROR_CODES.FORBIDDEN);
  });

  it("POST /api/system/config/reset 校验 keys 非空且 1~50 个非空字符串后透传", async () => {
    const keys = ["invoice.overdueRemindDays"];
    const res = await resetPOST(jsonReq("POST", "http://x/api/system/config/reset", { keys }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, data: { resetKeys: keys } });
    expect(mocks.resetConfigOverrides).toHaveBeenCalledTimes(1);
    expect(mocks.resetConfigOverrides).toHaveBeenCalledWith(USER, keys);

    const fifty = Array.from({ length: 50 }, (_, i) => `k${i}`);
    mocks.resetConfigOverrides.mockResolvedValueOnce({ resetKeys: fifty });
    expect((await resetPOST(jsonReq("POST", "http://x/api/system/config/reset", { keys: fifty }))).status).toBe(200);
  });

  it("POST /api/system/config/reset 拒绝空数组、空串元素、超 50 个、非数组及非法 JSON", async () => {
    for (const bad of [{}, { keys: [] }, { keys: [""] }, { keys: ["a", 1] }, { keys: Array(51).fill("k") }, { keys: "a" }]) {
      const res = await resetPOST(jsonReq("POST", "http://x/api/system/config/reset", bad));
      expect(res.status).toBe(400);
      expect((await res.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    const nonJson = await resetPOST(
      new Request("http://x/api/system/config/reset", { method: "POST", body: "{", headers: { "content-type": "application/json" } })
    );
    expect(nonJson.status).toBe(400);
    expect(mocks.resetConfigOverrides).not.toHaveBeenCalled();
  });

  it("POST /api/system/config/reset 未登录 401；service 403 映射且不吞错", async () => {
    mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401));
    expect((await resetPOST(jsonReq("POST", "http://x/api/system/config/reset", { keys: ["a"] }))).status).toBe(401);
    expect(mocks.resetConfigOverrides).not.toHaveBeenCalled();

    mocks.resetConfigOverrides.mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, "无权限修改参数", 403));
    const denied = await resetPOST(jsonReq("POST", "http://x/api/system/config/reset", { keys: ["ai.enabled"] }));
    expect(denied.status).toBe(403);
    expect((await denied.json()).errorCode).toBe(ERROR_CODES.FORBIDDEN);
  });
});
