import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import type { AuthOptions, Session } from "next-auth";
import type { JWT } from "next-auth/jwt";

const DAY = 24 * 60 * 60;
const require = createRequire(import.meta.url);
const nextAuthPkgDir = path.dirname(require.resolve("next-auth"));
// next-auth v4 未在 package.json exports 暴露 ./core;直接加载 CJS 入口,与 getServerSession/RouteHandler 内部同源
const authCore = require(path.join(nextAuthPkgDir, "core", "index.js")) as {
  AuthHandler: (params: {
    options: AuthOptions;
    req: {
      action: string;
      method: string;
      headers: Record<string, string>;
      cookies: Record<string, string>;
    };
  }) => Promise<SessionHandlerResult>;
};

type ActiveUserRow = {
  id: string;
  employeeNo: string;
  role: { code: string };
  roleVersion: number;
  mustChangePassword: boolean;
  sessionVersion: number;
};

function makeUserRow(sessionVersion: number, uid: string): ActiveUserRow {
  return {
    id: uid,
    employeeNo: "revoke-test",
    role: { code: "ADMIN" },
    roleVersion: 1,
    mustChangePassword: false,
    sessionVersion
  };
}

async function loadAuthWithUser(row: ActiveUserRow | null) {
  vi.resetModules();
  const findFirst = vi.fn(async () => row);
  vi.doMock("@/server/db/prisma", () => ({
    prisma: {
      user: { findFirst },
      role: { findUnique: vi.fn(async () => ({ permissions: [] })) }
    }
  }));
  const [{ authOptions }, jwtMod] = await Promise.all([
    import("@/server/auth"),
    import("next-auth/jwt")
  ]);
  return { authOptions, jwtMod, findFirst };
}

type SessionHandlerResult = {
  body?: unknown;
  status?: number;
  cookies?: Array<{ name: string; value: string; options?: { maxAge?: number } }>;
};

/**
 * 与 next-auth/next/index.js 中 getServerSession 的判定保持一致：
 * 仅当 body 非空（Object.keys(body).length > 0）且 status=200 时返回 body（RSC 下删掉 expires）。
 */
function getServerSessionLike(result: SessionHandlerResult): Record<string, unknown> | null {
  const { body, status = 200 } = result;
  if (body && typeof body !== "string" && Object.keys(body).length) {
    if (status === 200) {
      const copy = { ...(body as Record<string, unknown>) };
      delete copy.expires;
      return copy;
    }
    throw new Error((body as { message: string }).message);
  }
  return null;
}

async function requestSession(
  authOptions: AuthOptions,
  tokenValue: string
) {
  const cookieName = authOptions.useSecureCookies
    ? "__Secure-next-auth.session-token"
    : "next-auth.session-token";
  const res = await authCore.AuthHandler({
    options: { ...authOptions, providers: [] },
    req: {
      action: "session",
      method: "GET",
      headers: { host: "localhost:3000" },
      cookies: { [cookieName]: tokenValue }
    }
  });
  return { res, cookieName };
}

describe("session revocation / disabled user 会话失效链路", () => {
  afterEach(() => {
    vi.doUnmock("@/server/db/prisma");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("sessionVersion 被顶号失效时:getServerSession 得 null、不抛 JWT_SESSION_ERROR、清掉旧 Cookie", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const uid = "revoke-uid-version-mismatch";
    const { authOptions, jwtMod } = await loadAuthWithUser(makeUserRow(2, uid));
    const secret = String(authOptions.secret);
    const now = Math.floor(Date.now() / 1000);
    // 旧设备登录时 sessionVersion=1,另一设备登录后 DB 已升到 2
    const oldToken = {
      uid,
      employeeNo: "revoke-test",
      roleCode: "ADMIN",
      roleVersion: 1,
      mustChangePassword: false,
      sessionVersion: 1,
      remember: true,
      iat: now,
      exp: now + 7 * DAY
    } as unknown as JWT;
    const cookieValue = await jwtMod.encode({ token: oldToken, secret, maxAge: 7 * DAY });

    const { res, cookieName } = await requestSession(authOptions, cookieValue);

    expect(
      errorSpy.mock.calls.flat().map(String).join(" "),
      "会话被顶号属于正常业务路径,不应产生 JWT_SESSION_ERROR"
    ).not.toContain("JWT_SESSION_ERROR");

    // getServerSession 必须拿到 null,否则 DashboardLayout 会读到 session.user === undefined 报 500
    expect(getServerSessionLike(res)).toBeNull();

    // HTTP /api/auth/session 响应必须下发 Max-Age=0 清掉失效 Cookie,避免浏览器卡在失效状态
    const cleaned = (res.cookies ?? []).filter(
      (c) => c.name === cookieName && c.value === "" && Number(c.options?.maxAge) === 0
    );
    expect(cleaned.length).toBeGreaterThan(0);

    // 客户端 fetchData 语义:序列化后 Object.keys(data).length === 0 → 未登录(null)
    const jsonBody = JSON.parse(JSON.stringify(res.body)) as Record<string, unknown>;
    expect(Object.keys(jsonBody)).toHaveLength(0);
  });

  it("用户被禁用/删除(loadActiveUser 为 null)时:同样按未登录返回并清 Cookie", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const uid = "revoke-uid-disabled-user";
    const { authOptions, jwtMod } = await loadAuthWithUser(null);
    const secret = String(authOptions.secret);
    const now = Math.floor(Date.now() / 1000);
    const token = {
      uid,
      employeeNo: "revoke-test",
      roleCode: "ADMIN",
      sessionVersion: 1,
      remember: true,
      iat: now,
      exp: now + 7 * DAY
    } as unknown as JWT;
    const cookieValue = await jwtMod.encode({ token, secret, maxAge: 7 * DAY });

    const { res, cookieName } = await requestSession(authOptions, cookieValue);
    expect(errorSpy.mock.calls.flat().map(String).join(" ")).not.toContain("JWT_SESSION_ERROR");
    expect(getServerSessionLike(res)).toBeNull();
    expect(
      (res.cookies ?? []).some((c) => c.name === cookieName && Number(c.options?.maxAge) === 0)
    ).toBe(true);
  });

  it("jwt.encode 收到 null token 时不抛 EncryptJWT 错,session 回调对残缺 token 返回空 body", async () => {
    const { authOptions, jwtMod } = await loadAuthWithUser(makeUserRow(1, "revoke-uid-encode-null"));
    const encode = authOptions.jwt?.encode;
    if (!encode || !jwtMod.decode) throw new Error("jwt callbacks missing");

    const encodedEmpty = await encode({
      token: null as unknown as JWT,
      secret: String(authOptions.secret),
      maxAge: 7 * DAY
    });
    expect(encodedEmpty).toBe("");

    const sessionCb = authOptions.callbacks?.session;
    if (!sessionCb) throw new Error("session callback missing");
    const revokedSession = await sessionCb({
      session: { expires: new Date().toISOString() } as Session,
      token: null as unknown as JWT
    } as Parameters<typeof sessionCb>[0]);
    expect(Object.keys(revokedSession as object)).toHaveLength(0);
  });

  it("正常活跃会话不受影响:session.user 完整,remember=false 8h / remember=true 7d", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const uid = "revoke-uid-active-user";
    const { authOptions, jwtMod } = await loadAuthWithUser(makeUserRow(5, uid));
    const secret = String(authOptions.secret);

    for (const remember of [true, false]) {
      const token = {
        uid,
        employeeNo: "revoke-test",
        roleCode: "ADMIN",
        roleVersion: 1,
        mustChangePassword: false,
        sessionVersion: 5,
        remember,
        iat: Math.floor(Date.now() / 1000)
      } as unknown as JWT;
      const maxAge = remember ? 7 * DAY : 8 * 3600;
      const cookieValue = await jwtMod.encode({ token, secret, maxAge });
      const { res, cookieName } = await requestSession(authOptions, cookieValue);

      const sessionBody = getServerSessionLike(res) as unknown as Session;
      expect(sessionBody?.user?.id).toBe(uid);
      expect(sessionBody?.user?.roleCode).toBe("ADMIN");
      expect(sessionBody?.user?.sessionVersion).toBe(5);

      const refreshedCookie = (res.cookies ?? []).find((c) => c.name === cookieName);
      expect(refreshedCookie?.value).toBeTruthy();
      const decoded = await jwtMod.decode({ token: refreshedCookie!.value, secret });
      expect(decoded).toBeTruthy();
      const lifetime = Number(decoded!.exp) - Number(decoded!.iat);
      expect(Math.abs(lifetime - maxAge)).toBeLessThanOrEqual(5);
    }
    expect(errorSpy.mock.calls.flat().map(String).join(" ")).not.toContain("JWT_SESSION_ERROR");
  });
});
