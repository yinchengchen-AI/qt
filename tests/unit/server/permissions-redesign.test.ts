import { describe, it, expect } from "vitest";
import { ACTION, RESOURCE, ROLE_PERMISSIONS } from "@/lib/shared/permissions";
import { serializePermissions } from "@/app/(app)/admin/roles/_components/permission-matrix";
import { ERROR_CODES, ERROR_MESSAGES } from "@/lib/types/errors";

describe("系统重构权限资源与角色矩阵", () => {
  it("RESOURCE 包含 4 个新系统资源", () => {
    expect(RESOURCE.SYSTEM_OPS).toBe("SYSTEM_OPS");
    expect(RESOURCE.SYSTEM_CONFIG).toBe("SYSTEM_CONFIG");
    expect(RESOURCE.SYSTEM_DATA).toBe("SYSTEM_DATA");
    expect(RESOURCE.AI_USAGE).toBe("AI_USAGE");
  });

  it("ADMIN 静态兜底拥有新资源且 CONFIG/AI 含 EXPORT；非 ADMIN 静态角色默认不含", () => {
    const adminMap = new Map(ROLE_PERMISSIONS.ADMIN.map((p) => [p.resource, p.actions]));
    expect(adminMap.get(RESOURCE.SYSTEM_OPS)).toEqual(expect.arrayContaining([ACTION.READ, ACTION.CREATE, ACTION.UPDATE, ACTION.DELETE]));
    expect(adminMap.get(RESOURCE.SYSTEM_CONFIG)).toEqual(expect.arrayContaining([ACTION.EXPORT]));
    expect(adminMap.get(RESOURCE.AI_USAGE)).toEqual(expect.arrayContaining([ACTION.EXPORT]));
    for (const role of ["SALES", "FINANCE", "OPS", "EXPERT"] as const) {
      const resources = ROLE_PERMISSIONS[role].map((p) => p.resource);
      for (const r of [RESOURCE.SYSTEM_OPS, RESOURCE.SYSTEM_CONFIG, RESOURCE.SYSTEM_DATA, RESOURCE.AI_USAGE]) {
        expect(resources).not.toContain(r);
      }
    }
  });

  it("serializePermissions 不丢弃 REONCILIATION 或未知资源", () => {
    const map = new Map<string, Set<string>>([
      ["RECONCILIATION", new Set(["READ", "EXPORT"])],
      ["FUTURE_CUSTOM_RES", new Set(["READ"])],
      ["EMPTY_RES", new Set<string>()],
    ]);
    const out = serializePermissions(map);
    expect(out).toEqual(expect.arrayContaining([
      { resource: "RECONCILIATION", actions: expect.arrayContaining(["READ", "EXPORT"]) },
      { resource: "FUTURE_CUSTOM_RES", actions: ["READ"] },
    ]));
    expect(out.find((p) => p.resource === "EMPTY_RES")).toBeUndefined();
  });

  it("注册 AI_BUDGET_EXCEEDED 错误码与文案", () => {
    expect(ERROR_CODES.AI_BUDGET_EXCEEDED).toBe("AI_BUDGET_EXCEEDED");
    expect(ERROR_MESSAGES.AI_BUDGET_EXCEEDED).toContain("预算");
  });
});
