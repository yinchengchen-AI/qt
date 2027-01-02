// 回归线上事故 (digest 1278669662):
// 单点互踢(sessionVersion 不一致)或账号被禁用后, jwt callback 返 null,
// 旧实现导致 /api/auth/session 抛 JWT_SESSION_ERROR 且 getServerSession 返回 { user: undefined },
// 进而在 DashboardLayout 读 session.user.mustChangePassword 抛 500, 浏览器刷新死循环且无法自行恢复。
import "dotenv/config";
import { test, expect, type BrowserContext } from "@playwright/test";
import { encode } from "next-auth/jwt";
import bcrypt from "bcrypt";
import { prisma } from "@/server/db/prisma";
import type { RoleCode } from "@/lib/types/enums";

const SESSION_COOKIE = "next-auth.session-token";
const SESSION_MAX_AGE = 7 * 24 * 60 * 60;
const PASSWORD = "RevokeTest!234";

let tempUserId = "";
let tempEmployeeNo = "";

async function mintCookieForTempUser(context: BrowserContext) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: tempUserId },
    include: { role: { select: { code: true } } }
  });
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET missing for E2E session minting");
  const now = Math.floor(Date.now() / 1000);
  const value = await encode({
    token: {
      uid: user.id,
      employeeNo: user.employeeNo,
      roleCode: user.role.code as RoleCode,
      roleVersion: user.roleVersion,
      mustChangePassword: user.mustChangePassword,
      sessionVersion: user.sessionVersion,
      remember: true,
      iat: now,
      exp: now + SESSION_MAX_AGE
    },
    secret,
    maxAge: SESSION_MAX_AGE
  });
  await context.addCookies([{
    name: SESSION_COOKIE,
    value,
    domain: "localhost",
    path: "/",
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
    expires: now + SESSION_MAX_AGE
  }]);
}

test.describe.serial("31. 会话失效(单点互踢/禁用)回归", () => {
  test.beforeAll(async () => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: "SALES" },
      select: { id: true }
    });
    tempEmployeeNo = `e2e_revoke_${Date.now().toString(36)}`;
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const created = await prisma.user.create({
      data: {
        employeeNo: tempEmployeeNo,
        name: "E2E 会话失效测试",
        email: `${tempEmployeeNo}@example.test`,
        passwordHash,
        roleId: role.id,
        status: "ACTIVE",
        isSystem: false,
        mustChangePassword: false,
        sessionVersion: 1
      }
    });
    tempUserId = created.id;
  });

  test.afterAll(async () => {
    if (tempUserId) {
      await prisma.user.update({
        where: { id: tempUserId },
        data: { deletedAt: new Date(), status: "DISABLED" }
      }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  test("31.1 sessionVersion 被新登录顶掉后:访问 / 和 /dashboard 跳登录页(不 500),失效 Cookie 被清除", async ({ page, context }) => {
    await mintCookieForTempUser(context);

    // 基线:旧 token 当前仍有效
    const before = await context.request.get("/api/auth/me");
    expect(before.status()).toBe(200);
    expect((await before.json()).data?.user?.id).toBe(tempUserId);

    // 模拟另一台设备登录导致 sessionVersion +1(顶号)
    await prisma.user.update({
      where: { id: tempUserId },
      data: { sessionVersion: { increment: 1 } }
    });
    // 服务端 loadActiveUser 有 2s TTL 缓存, 测试进程直接改库不触发进程内 invalidateAuthCache,
    // 等待缓存自然过期后再请求。
    await new Promise((r) => setTimeout(r, 2300));

    // 纯 HTTP 直达页面(RSC getServerSession 路径,不经浏览器 JS):必须 307 跳 /login,不能 500
    for (const path of ["/", "/dashboard"]) {
      const res = await context.request.get(path, { maxRedirects: 0 });
      expect([307, 308], `${path} 不应返回 500`).toContain(res.status());
      expect(res.headers()["location"] ?? "").toContain("/login");
    }
    const dashRes = await context.request.get("/dashboard", { maxRedirects: 0 });
    expect(dashRes.headers()["location"] ?? "").toContain("reason=session-revoked");

    // 浏览器真实访问:页面正常落到登录页,不出现 500 错误编号
    await page.goto("/");
    await page.waitForURL(/\/login/, { timeout: 15_000 });
    await expect(page.getByPlaceholder("工号", { exact: true })).toBeVisible();
    await expect(page.getByText(/错误编号/)).toHaveCount(0);

    await page.goto("/dashboard");
    await page.waitForURL(/\/login/, { timeout: 15_000 });
    await expect(page.getByText(/错误编号/)).toHaveCount(0);

    // NextAuth 客户端 SessionProvider 拉 /api/auth/session 后,失效 Cookie 必须被服务端清掉
    const sessionRes = await context.request.get("/api/auth/session");
    expect(sessionRes.status()).toBe(200);
    expect(await sessionRes.json()).toEqual({});
    const cookies = await context.cookies();
    const remaining = cookies.filter((c) => c.name.startsWith(SESSION_COOKIE) && c.value !== "");
    expect(remaining).toHaveLength(0);

    const me = await (await context.request.get("/api/auth/me")).json();
    expect(me.data?.user).toBeNull();
  });

  test("31.2 被顶号用户不清 Cookie 直接在登录页重新登录即可恢复", async ({ page, context }) => {
    await mintCookieForTempUser(context);
    await prisma.user.update({
      where: { id: tempUserId },
      data: { sessionVersion: { increment: 1 } }
    });
    await new Promise((r) => setTimeout(r, 2300));
    // 先确认旧会话已失效,但不手动 clearCookies
    await page.goto("/dashboard");
    await page.waitForURL(/\/login/, { timeout: 15_000 });

    await page.getByPlaceholder("工号", { exact: true }).fill(tempEmployeeNo);
    await page.getByPlaceholder("密码", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "登 录", exact: true }).click();
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    await expect(page.getByText(/错误编号/)).toHaveCount(0);

    const me = await (await context.request.get("/api/auth/me")).json();
    expect(me.data?.user?.id).toBe(tempUserId);
  });

  test("31.3 会话期间账号被禁用:访问受保护页面同样跳登录页不 500", async ({ page, context }) => {
    await mintCookieForTempUser(context);
    await prisma.user.update({
      where: { id: tempUserId },
      data: { status: "DISABLED" }
    });
    await new Promise((r) => setTimeout(r, 2300));
    try {
      const res = await context.request.get("/dashboard", { maxRedirects: 0 });
      expect([307, 308]).toContain(res.status());
      expect(res.headers()["location"] ?? "").toContain("/login");

      await page.goto("/");
      await page.waitForURL(/\/login/, { timeout: 15_000 });
      await expect(page.getByText(/错误编号/)).toHaveCount(0);
    } finally {
      await prisma.user.update({
        where: { id: tempUserId },
        data: { status: "ACTIVE" }
      });
    }
  });
});
