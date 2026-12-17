import { afterEach, describe, expect, it, vi } from "vitest";

const UID = "auth-cache-independent-bundles-test";
type Token = { uid: string; sessionVersion: number };
type AuthModule = typeof import("@/server/auth");

async function runJwt(auth: AuthModule, sessionVersion: number): Promise<Token | null> {
  const jwt = auth.authOptions.callbacks?.jwt as unknown as
    | ((args: { token: Token }) => Promise<Token | null>)
    | undefined;
  if (!jwt) throw new Error("jwt callback missing");
  return jwt({ token: { uid: UID, sessionVersion } });
}

describe("auth user cache across independent module instances", () => {
  afterEach(() => {
    vi.doUnmock("@/server/db/prisma");
    vi.resetModules();
  });

  it("observes invalidation through another bundled auth module", async () => {
    let currentSessionVersion = 1;
    const findFirst = vi.fn(async () => ({
      id: UID,
      employeeNo: "cache-test",
      role: { code: "ADMIN" },
      roleVersion: 0,
      mustChangePassword: false,
      sessionVersion: currentSessionVersion
    }));
    vi.doMock("@/server/db/prisma", () => ({ prisma: { user: { findFirst } } }));

    const first = await import("@/server/auth");
    await expect(runJwt(first, 1)).resolves.toMatchObject({ sessionVersion: 1 });

    vi.resetModules();
    const second = await import("@/server/auth");
    currentSessionVersion = 2;
    second.invalidateAuthCache(UID);

    try {
      await expect(runJwt(first, 2)).resolves.toMatchObject({ sessionVersion: 2 });
      expect(findFirst).toHaveBeenCalledTimes(2);
    } finally {
      second.invalidateAuthCache(UID);
    }
  });
});
