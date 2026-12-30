import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import bcrypt from "bcrypt";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";

const sessionMocks = vi.hoisted(() => ({
  getServerSession: vi.fn(async (): Promise<unknown> => null),
}));

vi.mock("next-auth", () => ({
  getServerSession: sessionMocks.getServerSession,
}));

import { prisma } from "@/server/db/prisma";
import { requireSession } from "@/server/auth/session";
import { issueResetToken } from "@/server/auth/password-reset";
import { userCreateSchema, userResetPasswordSchema } from "@/lib/validators/user";
import { GET as listUsersRoute, POST as createUserRoute } from "@/app/api/users/route";
import { PATCH as updateUserRoute } from "@/app/api/users/[id]/route";
import { POST as toggleStatusRoute } from "@/app/api/users/[id]/toggle-status/route";
import { POST as resetPasswordRoute } from "@/app/api/users/[id]/reset-password/route";
import { POST as passwordChangeRoute } from "@/app/api/auth/password-change/route";
import { POST as confirmResetRoute } from "@/app/api/auth/password-reset/confirm/route";

// 本地只允许 /qt_biz_ci_test；GitHub Actions 允许其 loopback 临时库。
const allowedDbUrl = assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);
const expectedDbName = allowedDbUrl.pathname.replace(/^\//, "");
const TAG = `pwflow${Date.now().toString(36)}`;
const createdUserIds: string[] = [];
const createdEmployeeNos: string[] = [];

let adminActor = {
  id: "",
  employeeNo: "",
  name: "",
  email: "",
  roleCode: "ADMIN" as const,
};
let salesRoleId = "";

function makeSession(u: { id: string; employeeNo: string; name: string; email: string; roleCode: string }, mustChangePassword: boolean) {
  return {
    user: {
      ...u,
      roleVersion: 1,
      sessionVersion: 1,
      mustChangePassword,
      permissions: [],
    },
    expires: new Date(Date.now() + 3600_000).toISOString(),
  };
}

function adminSession() {
  return makeSession(adminActor, false);
}

function jsonReq(path: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeAll(async () => {
  const rows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  if (rows[0]?.db !== expectedDbName) {
    throw new Error(`拒绝在非隔离库运行测试: 实际连接库 ${rows[0]?.db} != ${expectedDbName}`);
  }
  const admin = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  const salesRole = await prisma.role.findUnique({ where: { code: "SALES" }, select: { id: true } });
  if (!admin || !salesRole) {
    throw new Error("隔离测试库缺少 ADMIN / SALES 种子数据，请先执行 migrate 与 seed");
  }
  adminActor = { ...admin, roleCode: "ADMIN" };
  salesRoleId = salesRole.id;
  sessionMocks.getServerSession.mockResolvedValue(adminSession());
});

afterAll(async () => {
  try {
    if (createdUserIds.length > 0) {
      await prisma.passwordResetToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.operationLog.deleteMany({
        where: {
          OR: [
            { entity: "User", entityId: { in: createdUserIds } },
            { entity: "Auth", entityId: { in: [...createdUserIds, ...createdEmployeeNos] } },
          ],
        },
      });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  } finally {
    sessionMocks.getServerSession.mockReset();
    await prisma.$disconnect();
  }
});

describe("账号创建、强制改密与重置闭环（真实 PG）", () => {
  it("创建归一与脱敏 → 未改密服务端拦截 → 本人改密 → 管理员重置清锁踢会话 → token 确认作废旧链接", async () => {
    const rawEmployeeNo = `PwFlow${Date.now().toString(36).slice(-6)}`;
    const normalizedEmployeeNo = rawEmployeeNo.toLowerCase();
    createdEmployeeNos.push(normalizedEmployeeNo);

    // 1) 管理员创建账号：输入带空格与大写，服务端统一归一，响应不含 passwordHash
    sessionMocks.getServerSession.mockResolvedValue(adminSession());
    const createRes = await createUserRoute(jsonReq("/api/users", "POST", {
      employeeNo: `  ${rawEmployeeNo}  `,
      name: "  密码闭环测试  ",
      email: `  ${normalizedEmployeeNo}@Example.COM  `,
      roleId: salesRoleId,
      status: "ACTIVE",
    }));
    const createBody = await createRes.json();
    expect(createRes.status).toBe(200);
    expect(createBody.code).toBe(0);
    expect(createBody.data.employeeNo).toBe(normalizedEmployeeNo);
    expect(createBody.data.name).toBe("密码闭环测试");
    expect(createBody.data.email).toBe(`${normalizedEmployeeNo}@example.com`);
    expect(createBody.data.mustChangePassword).toBe(true);
    expect(typeof createBody.data.initialPassword).toBe("string");
    expect("passwordHash" in createBody.data).toBe(false);

    const userId = createBody.data.id as string;
    const initialPassword = createBody.data.initialPassword as string;
    createdUserIds.push(userId);

    // 2) mustChangePassword 用户在服务端 requireSession 与业务 API 双重被拦（403）
    sessionMocks.getServerSession.mockResolvedValue(
      makeSession({ ...adminActor, id: userId, employeeNo: normalizedEmployeeNo, roleCode: "SALES" }, true)
    );
    await expect(requireSession()).rejects.toMatchObject({
      status: 403,
      message: "请先修改登录密码后再操作",
    });
    const blockedRes = await listUsersRoute(jsonReq("/api/users", "GET"));
    expect(blockedRes.status).toBe(403);

    // 3) 本人改密：当前密码错误 / 超 72 字节 / 新旧相同分别拒绝，且不改哈希
    const beforeRow = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const wrongCurrentRes = await passwordChangeRoute(jsonReq("/api/auth/password-change", "POST", {
      currentPassword: "WrongPassword!",
      newPassword: "NewPassword!2026",
    }));
    expect(wrongCurrentRes.status).toBe(400);
    expect((await wrongCurrentRes.json()).message).toBe("当前密码不正确");

    const tooLongPassword = "汉".repeat(25); // 75 UTF-8 字节 > bcrypt 72 字节上限
    const tooLongRes = await passwordChangeRoute(jsonReq("/api/auth/password-change", "POST", {
      currentPassword: initialPassword,
      newPassword: tooLongPassword,
    }));
    expect(tooLongRes.status).toBe(400);
    expect((await tooLongRes.json()).message).toContain("72 字节");

    const sameRes = await passwordChangeRoute(jsonReq("/api/auth/password-change", "POST", {
      currentPassword: initialPassword,
      newPassword: initialPassword,
    }));
    expect(sameRes.status).toBe(400);
    expect((await sameRes.json()).message).toContain("不能与当前密码相同");

    const unchangedHashRow = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(unchangedHashRow.passwordHash).toBe(beforeRow.passwordHash);
    expect(unchangedHashRow.mustChangePassword).toBe(true);

    // 4) 正确改密：清标记、作废未用重置 token、sessionVersion +1，写新哈希
    const tokenBeforeSelfChange = await issueResetToken({ userId });
    const changedRes = await passwordChangeRoute(jsonReq("/api/auth/password-change", "POST", {
      currentPassword: initialPassword,
      newPassword: "NewPassword!2026",
    }));
    expect(changedRes.status).toBe(200);
    const changedBody = await changedRes.json();
    expect(changedBody.code).toBe(0);
    expect(changedBody.data).toEqual({ ok: true, reLoginRequired: true });

    const afterSelfChange = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(afterSelfChange.mustChangePassword).toBe(false);
    expect(afterSelfChange.sessionVersion).toBe(beforeRow.sessionVersion + 1);
    expect(await bcrypt.compare("NewPassword!2026", afterSelfChange.passwordHash)).toBe(true);
    const oldTokenRow = await prisma.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash: tokenBeforeSelfChange.tokenHash },
    });
    expect(oldTokenRow.usedAt).not.toBeNull();

    // 5) 管理员重置：拒绝超 72 字节；合法重置清锁、踢旧会话、强制下次改密、作废未用 token
    sessionMocks.getServerSession.mockResolvedValue(adminSession());
    const adminResetTooLong = await resetPasswordRoute(
      jsonReq(`/api/users/${userId}/reset-password`, "POST", { password: tooLongPassword }),
      { params: Promise.resolve({ id: userId }) }
    );
    expect(adminResetTooLong.status).toBe(400);

    await prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: 4, lockedUntil: new Date(Date.now() + 30 * 60_000) },
    });
    const tokenBeforeAdminReset = await issueResetToken({ userId });
    const resetRes = await resetPasswordRoute(
      jsonReq(`/api/users/${userId}/reset-password`, "POST", { password: "AdminSet!2026" }),
      { params: Promise.resolve({ id: userId }) }
    );
    expect(resetRes.status).toBe(200);

    const afterAdminReset = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(afterAdminReset.mustChangePassword).toBe(true);
    expect(afterAdminReset.failedLoginCount).toBe(0);
    expect(afterAdminReset.lockedUntil).toBeNull();
    expect(afterAdminReset.lastFailedLoginAt).toBeNull();
    expect(afterAdminReset.sessionVersion).toBe(afterSelfChange.sessionVersion + 1);
    expect(await bcrypt.compare("AdminSet!2026", afterAdminReset.passwordHash)).toBe(true);
    expect(await bcrypt.compare(initialPassword, afterAdminReset.passwordHash)).toBe(false);
    const adminResetTokenRow = await prisma.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash: tokenBeforeAdminReset.tokenHash },
    });
    expect(adminResetTokenRow.usedAt).not.toBeNull();

    // 6) 持有重置链接的 confirm 同样校验 72 字节、踢会话，并作废同账号其它未用 token
    const t1 = await issueResetToken({ userId });
    const t2 = await issueResetToken({ userId });
    const confirmTooLong = await confirmResetRoute(jsonReq("/api/auth/password-reset/confirm", "POST", {
      token: t1.token,
      newPassword: tooLongPassword,
    }));
    expect(confirmTooLong.status).toBe(400);

    const confirmRes = await confirmResetRoute(jsonReq("/api/auth/password-reset/confirm", "POST", {
      token: t1.token,
      newPassword: "FinalPass!9999",
    }));
    expect(confirmRes.status).toBe(200);
    const afterConfirm = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(afterConfirm.mustChangePassword).toBe(false);
    expect(afterConfirm.sessionVersion).toBe(afterAdminReset.sessionVersion + 1);
    expect(await bcrypt.compare("FinalPass!9999", afterConfirm.passwordHash)).toBe(true);

    const t2Row = await prisma.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: t2.tokenHash } });
    expect(t2Row.usedAt).not.toBeNull();
    const reuseT2 = await confirmResetRoute(jsonReq("/api/auth/password-reset/confirm", "POST", {
      token: t2.token,
      newPassword: "ShouldNotApply!123",
    }));
    expect(reuseT2.status).toBe(400);
  });

  it("编辑账号、状态切换（含 noop）响应均不返回 passwordHash，邮箱归一小写", async () => {
    sessionMocks.getServerSession.mockResolvedValue(adminSession());
    const employeeNo = `${TAG}-edit`;
    createdEmployeeNos.push(employeeNo);
    const createRes = await createUserRoute(jsonReq("/api/users", "POST", {
      employeeNo,
      name: "编辑脱敏测试",
      email: `${employeeNo}@example.com`,
      roleId: salesRoleId,
      status: "ACTIVE",
    }));
    const created = await createRes.json();
    expect(created.code).toBe(0);
    const id = created.data.id as string;
    createdUserIds.push(id);

    const patchRes = await updateUserRoute(
      jsonReq(`/api/users/${id}`, "PATCH", { email: "  EDITED@Example.COM  " }),
      { params: Promise.resolve({ id }) }
    );
    const patched = await patchRes.json();
    expect(patched.code).toBe(0);
    expect(patched.data.email).toBe("edited@example.com");
    expect("passwordHash" in patched.data).toBe(false);

    for (let i = 0; i < 2; i++) {
      const toggleRes = await toggleStatusRoute(
        jsonReq(`/api/users/${id}/toggle-status`, "POST", { status: "DISABLED" }),
        { params: Promise.resolve({ id }) }
      );
      const toggled = await toggleRes.json();
      expect(toggled.code).toBe(0);
      expect(toggled.data.status).toBe("DISABLED");
      expect("passwordHash" in toggled.data).toBe(false);
    }
  });

  it("密码与账号纯校验器统一字节上限与 trim/小写归一", () => {
    expect(userResetPasswordSchema.safeParse({ password: "汉".repeat(25) }).success).toBe(false);
    expect(userResetPasswordSchema.safeParse({ password: "汉".repeat(20) }).success).toBe(true);
    expect(userCreateSchema.safeParse({
      employeeNo: "   ",
      name: "张三",
      email: "a@b.com",
      roleId: "role-1",
    }).success).toBe(false);
    const ok = userCreateSchema.parse({
      employeeNo: "  EMP001  ",
      name: "  张三  ",
      email: " A@B.COM ",
      roleId: "role-1",
    });
    expect(ok.employeeNo).toBe("emp001");
    expect(ok.name).toBe("张三");
    expect(ok.email).toBe("a@b.com");
  });
});
