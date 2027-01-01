import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import {
  ACTION,
  RESOURCE,
  ROLE_PERMISSIONS,
  setRuntimePermissions,
} from "@/lib/shared/permissions";

const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...mod,
    requireSession: async (): Promise<SessionUser> => {
      if (!sessionHolder.actor) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
      return sessionHolder.actor;
    },
  };
});

import { POST } from "@/app/api/statistics/invoice-data-quality/reclassify/route";
import { prisma } from "@/server/db/prisma";
import { runInvoiceDqReclassify } from "@/server/services/invoice/data-quality";

function actor(roleCode: SessionUser["roleCode"]): SessionUser {
  return { id: `${roleCode.toLowerCase()}-user`, employeeNo: roleCode, name: roleCode, email: `${roleCode}@example.test`, roleCode, permissions: [] };
}

function req(body: unknown): Request {
  return new Request("http://localhost/api/statistics/invoice-data-quality/reclassify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  sessionHolder.actor = null;
});

describe("在线 DQ 重分类路由薄层与双层权限门", () => {
  it("未登录 401，SALES/OPS/EXPERT 即使调用预览或 apply 也 403", async () => {
    expect((await POST(req({ apply: false }))).status).toBe(401);
    for (const role of ["SALES", "OPS", "EXPERT"] as const) {
      sessionHolder.actor = actor(role);
      expect((await POST(req({ apply: false }))).status).toBe(403);
      expect((await POST(req({ apply: true }))).status).toBe(403);
    }
  });

  it("非布尔 apply 返回 400；FINANCE 默认空 body 走预览且零写入", async () => {
    sessionHolder.actor = actor("FINANCE");
    expect((await POST(req({ apply: "yes" }))).status).toBe(400);
    const beforeLogs = await prisma.operationLog.count({ where: { action: "INVOICE_DQ_RECLASSIFY" } });
    const res = await POST(new Request("http://localhost/api/statistics/invoice-data-quality/reclassify", { method: "POST" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.code).toBe(0);
    expect(json.data.apply).toBe(false);
    expect(typeof json.data.createCount).toBe("number");
    expect(typeof json.data.autoResolveCount).toBe("number");
    expect(typeof json.data.reopenCount).toBe("number");
    expect(await prisma.operationLog.count({ where: { action: "INVOICE_DQ_RECLASSIFY" } })).toBe(beforeLogs);
  });

  it("FINANCE 被撤销 INVOICE.UPDATE 时 service 与路由同样拒绝", async () => {
    const perms = ROLE_PERMISSIONS.FINANCE.map((p) =>
      p.resource === RESOURCE.INVOICE ? { ...p, actions: p.actions.filter((a) => a !== ACTION.UPDATE) } : p,
    );
    setRuntimePermissions("FINANCE", perms);
    try {
      sessionHolder.actor = actor("FINANCE");
      await expect(runInvoiceDqReclassify(sessionHolder.actor, { apply: false })).rejects.toMatchObject({ status: 403 });
      expect((await POST(req({ apply: false }))).status).toBe(403);
    } finally {
      setRuntimePermissions("FINANCE", ROLE_PERMISSIONS.FINANCE);
    }
    // 恢复当前 DB 角色矩阵（若环境自定义过 FINANCE 权限）
    const dbRole = await prisma.role.findUnique({ where: { code: "FINANCE" }, select: { permissions: true } });
    if (dbRole?.permissions && Array.isArray(dbRole.permissions)) {
      setRuntimePermissions("FINANCE", dbRole.permissions as never);
    }
  });
});
