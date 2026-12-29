import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { RoleCode } from "@/lib/types/enums";
import type { SessionUser } from "@/lib/types/session";

const sessionMock = vi.hoisted(() => ({
  current: null as SessionUser | null,
}));

vi.mock("@/server/auth/session", () => ({
  requireSession: vi.fn(async () => {
    if (!sessionMock.current) throw Object.assign(new Error("请先登录"), { status: 401 });
    return sessionMock.current;
  }),
}));

import { assertCronOrPermission } from "@/server/auth/job-auth";
import { setRuntimePermissions, _resetRuntimePermissionsForTests, RESOURCE, ACTION } from "@/lib/shared/permissions";

function makeUser(roleCode: RoleCode, id = "u-ops"): SessionUser {
  return {
    id,
    employeeNo: id,
    name: id,
    email: `${id}@example.com`,
    roleCode,
    permissions: [],
  };
}

describe("job 双通道鉴权", () => {
  const OLD = process.env.CRON_SECRET;
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    sessionMock.current = null;
    process.env.CRON_SECRET = "s3cret";
  });
  afterEach(() => {
    if (OLD === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = OLD;
  });

  it("支持 Authorization Bearer 与 x-cron-secret 两种头", async () => {
    const r1 = await assertCronOrPermission(new Request("http://x", { headers: { Authorization: "Bearer s3cret" } }));
    const r2 = await assertCronOrPermission(new Request("http://x", { headers: { "x-cron-secret": "s3cret" } }));
    expect(r1).toEqual({ via: "cron" });
    expect(r2).toEqual({ via: "cron" });
  });

  it("无 secret 头时走 session 并要求 SYSTEM_OPS.UPDATE 权限", async () => {
    sessionMock.current = makeUser("OPS", "u-ops");
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }]);
    await expect(assertCronOrPermission(new Request("http://x"))).rejects.toMatchObject({ status: 403 });
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.UPDATE] }]);
    const r = await assertCronOrPermission(new Request("http://x"));
    expect(r.via).toBe("session");
    if (r.via === "session") expect(r.user.id).toBe("u-ops");
  });

  it("CRON_SECRET 未配置或为空字符串时不接受 cron 头，回落 session 鉴权", async () => {
    for (const val of [undefined, ""]) {
      if (val === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = val;
      await expect(
        assertCronOrPermission(new Request("http://x", { headers: { Authorization: "Bearer s3cret" } })),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        assertCronOrPermission(new Request("http://x", { headers: { "x-cron-secret": "" } })),
      ).rejects.toMatchObject({ status: 401 });
    }
  });

  it("secret 不匹配且未登录抛 401；secret 匹配时无需 session", async () => {
    await expect(
      assertCronOrPermission(new Request("http://x", { headers: { Authorization: "Bearer wrong" } })),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      assertCronOrPermission(new Request("http://x", { headers: { "x-cron-secret": "wrong" } })),
    ).rejects.toMatchObject({ status: 401 });
    const r = await assertCronOrPermission(
      new Request("http://x", { headers: { "x-cron-secret": "s3cret", Authorization: "Bearer wrong" } }),
    );
    expect(r.via).toBe("cron");
  });

  it("支持自定义 permission 参数覆盖默认 SYSTEM_OPS.UPDATE", async () => {
    sessionMock.current = makeUser("SALES", "u-sales");
    setRuntimePermissions("SALES", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }]);
    await expect(assertCronOrPermission(new Request("http://x"))).rejects.toMatchObject({ status: 403 });
    const r = await assertCronOrPermission(new Request("http://x"), {
      resource: RESOURCE.SYSTEM_CONFIG,
      action: ACTION.READ,
    });
    expect(r).toMatchObject({ via: "session", user: { id: "u-sales" } });
  });
});
