// 非认证专项测试使用 test-issued NextAuth JWT，避免消耗生产 credentials 限流。
// 专用登录、错误密码、登出、快速重登和 session revocation 测试仍走真实 UI/credentials。
import type { Browser, Cookie, Page } from "@playwright/test";
import { encode } from "next-auth/jwt";
import * as fs from "node:fs";
import path from "node:path";
import { prisma } from "@/server/db/prisma";
import type { RoleCode } from "@/lib/types/enums";

const SESSION_MAX_AGE = 7 * 24 * 60 * 60;
const SESSION_COOKIE = "next-auth.session-token";
const cache = new Map<string, Promise<Cookie[]>>();

type AuthMeBody = {
  data?: { user?: { id?: string; employeeNo?: string } | null } | null;
} | null;

async function verifySessionCookies(
  browser: Browser,
  employeeNo: string,
  cookies: Cookie[],
  expectedUserId?: string
): Promise<boolean> {
  const context = await browser.newContext();
  try {
    await context.addCookies(cookies);
    const response = await context.request.get("/api/auth/me");
    const body = await response.json().catch(() => null) as AuthMeBody;
    const user = body?.data?.user;
    return response.ok() && user?.employeeNo === employeeNo && (!expectedUserId || user.id === expectedUserId);
  } finally {
    await context.close();
  }
}

async function mintSessionCookies(browser: Browser, employeeNo: string): Promise<Cookie[]> {
  const user = await prisma.user.findFirst({
    where: { employeeNo, deletedAt: null, status: "ACTIVE", isSystem: false },
    select: {
      id: true,
      employeeNo: true,
      role: { select: { code: true } },
      roleVersion: true,
      mustChangePassword: true,
      sessionVersion: true
    }
  });
  if (!user) throw new Error(`active test user not found: ${employeeNo}`);

  const now = Math.floor(Date.now() / 1000);
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET is required for test sessions");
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
  const cookies: Cookie[] = [{
    name: SESSION_COOKIE,
    value,
    domain: "localhost",
    path: "/",
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
    expires: now + SESSION_MAX_AGE
  }];
  if (!(await verifySessionCookies(browser, employeeNo, cookies, user.id))) {
    throw new Error(`test session verification failed: ${employeeNo}`);
  }
  return cookies;
}

export async function loginCookiesOnce(browser: Browser, employeeNo: string): Promise<Cookie[]> {
  const cached = cache.get(employeeNo);
  if (cached) {
    const cookies = await cached;
    if (await verifySessionCookies(browser, employeeNo, cookies)) return cookies;
    cache.delete(employeeNo);
  }

  const pending = mintSessionCookies(browser, employeeNo);
  cache.set(employeeNo, pending);
  pending.catch(() => cache.delete(employeeNo));
  return pending;
}

export async function ensureValidStorageState(browser: Browser, employeeNo: string, storageStatePath: string): Promise<void> {
  if (fs.existsSync(storageStatePath)) {
    const existing = await browser.newContext({ storageState: storageStatePath }).catch(() => null);
    if (existing) {
      try {
        const response = await existing.request.get("/api/auth/me");
        const body = await response.json().catch(() => null) as AuthMeBody;
        if (response.ok() && body?.data?.user?.employeeNo === employeeNo) return;
      } catch {
        // Invalid state falls through to a verified test session.
      } finally {
        await existing.close();
      }
    }
  }

  const cookies = await loginCookiesOnce(browser, employeeNo);
  fs.mkdirSync(path.dirname(storageStatePath), { recursive: true });
  const context = await browser.newContext();
  try {
    await context.addCookies(cookies);
    await context.storageState({ path: storageStatePath });
  } finally {
    await context.close();
  }
}

export async function loginWithCredentials(page: Page, employeeNo: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("工号", { exact: true }).fill(employeeNo);
  await page.getByPlaceholder("密码", { exact: true }).fill(password);

  const submit = async () => {
    const responsePromise = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/auth/callback/credentials" && response.request().method() === "POST"
    );
    await page.getByRole("button", { name: "登 录", exact: true }).click();
    return responsePromise;
  };

  let response = await submit();
  console.log(`[credentials ${employeeNo}] status=${response.status()}`);
  if (response.status() === 429) {
    console.log(`[credentials ${employeeNo}] rate limited; waiting 60s before one retry`);
    await page.waitForTimeout(60_000);
    response = await submit();
    console.log(`[credentials ${employeeNo}] retry status=${response.status()}`);
  }
  if (!response.ok()) throw new Error(`credentials login failed with HTTP ${response.status()}`);

  try {
    await page.waitForURL(/dashboard/, { timeout: 10000 });
  } catch (error) {
    const readyState = await page.evaluate(() => document.readyState);
    throw new Error(`credentials navigation failed after HTTP ${response.status()}; url=${page.url()} readyState=${readyState}`, { cause: error });
  }
}
