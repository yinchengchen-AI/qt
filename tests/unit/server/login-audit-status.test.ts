import { describe, it, expect, vi, beforeEach } from "vitest";

const createMock = vi.hoisted(() =>
  vi.fn(async (_args: { data: { status?: string; diff?: unknown } }) => ({})),
);
vi.mock("@/server/db/prisma", () => ({ prisma: { operationLog: { create: createMock } } }));

import { writeLoginAudit } from "@/server/auth/login-audit";

describe("login-audit status", () => {
  beforeEach(() => createMock.mockClear());

  it("失败类写 FAILURE，成功类写 SUCCESS", async () => {
    for (const action of ["LOGIN_FAIL", "LOGIN_LOCKED", "LOGIN_RATE_LIMITED", "PASSWORD_RESET_INVALID"] as const) {
      await writeLoginAudit({ action, employeeNo: "E001" });
      expect(createMock.mock.calls.at(-1)?.[0]?.data.status).toBe("FAILURE");
      expect(createMock.mock.calls.at(-1)?.[0]?.data.diff).toEqual({ action, employeeNo: "E001", reason: null });
    }
    for (const action of ["LOGIN_SUCCESS", "PASSWORD_CHANGED", "PASSWORD_RESET_CONSUMED"] as const) {
      await writeLoginAudit({ action, employeeNo: "E001" });
      expect(createMock.mock.calls.at(-1)?.[0]?.data.status).toBe("SUCCESS");
      expect(createMock.mock.calls.at(-1)?.[0]?.data.diff).toEqual({ action, employeeNo: "E001", reason: null });
    }
  });

  it("保持 diff / entity / entityId 原有形状与默认值", async () => {
    await writeLoginAudit({ action: "LOGIN_FAIL", employeeNo: "E001", reason: "密码错误" });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0]?.[0]?.data).toMatchObject({
      entity: "Auth",
      entityId: "E001",
      action: "LOGIN_FAIL",
      diff: { action: "LOGIN_FAIL", employeeNo: "E001", reason: "密码错误" },
      status: "FAILURE",
    });

    await writeLoginAudit({ action: "PASSWORD_RESET_REQUESTED" });
    expect(createMock.mock.calls.at(-1)?.[0]?.data).toMatchObject({
      entity: "Auth",
      entityId: "anonymous",
      diff: { action: "PASSWORD_RESET_REQUESTED", employeeNo: null, reason: null },
      status: "SUCCESS",
    });
  });
});
