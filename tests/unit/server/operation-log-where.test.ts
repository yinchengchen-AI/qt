// buildOperationLogWhere / buildOperationLogOrderBy 纯函数单测：查询参数 -> Prisma where/orderBy 的映射
import { describe, it, expect } from "vitest";
import {
  buildOperationLogWhere,
  buildOperationLogOrderBy,
} from "@/server/services/admin/operation-log";

describe("buildOperationLogWhere", () => {
  it("空参数 -> 空 where", () => {
    expect(buildOperationLogWhere({})).toEqual({});
  });

  it("等值过滤:entity / action / actorId / entityId / status", () => {
    expect(
      buildOperationLogWhere({
        entity: "Contract",
        action: "CONTRACT_SUBMIT",
        actorId: "u1",
        entityId: "c1",
        status: "FAILURE",
      }),
    ).toEqual({
      AND: expect.arrayContaining([
        { entity: "Contract" },
        { action: "CONTRACT_SUBMIT" },
        { actorId: "u1" },
        { entityId: "c1" },
        { status: "FAILURE" },
      ]),
    });
  });

  it("ip 走 contains(支持前缀匹配)", () => {
    expect(buildOperationLogWhere({ ip: "10.0." })).toEqual({
      AND: [{ ip: { contains: "10.0." } }],
    });
  });

  it("keyword -> 对象ID/路径/请求ID/失败原因/IP 五路 insensitive OR", () => {
    expect(buildOperationLogWhere({ keyword: "abc" })).toEqual({
      AND: [
        {
          OR: [
            { entityId: { contains: "abc", mode: "insensitive" } },
            { path: { contains: "abc", mode: "insensitive" } },
            { requestId: { contains: "abc", mode: "insensitive" } },
            { errorMessage: { contains: "abc", mode: "insensitive" } },
            { ip: { contains: "abc", mode: "insensitive" } },
          ],
        },
      ],
    });
  });

  it("时间范围:from/to -> at gte/lte; 单边也生效", () => {
    const from = new Date("2026-08-01T00:00:00Z");
    const to = new Date("2026-08-19T23:59:59Z");
    expect(buildOperationLogWhere({ from, to })).toEqual({
      AND: [{ at: { gte: from, lte: to } }],
    });
    expect(buildOperationLogWhere({ from })).toEqual({ AND: [{ at: { gte: from } }] });
    expect(buildOperationLogWhere({ to })).toEqual({ AND: [{ at: { lte: to } }] });
  });

  it("组合过滤:keyword 与普通等值条件并存", () => {
    const w = buildOperationLogWhere({ entity: "Invoice", keyword: "INV" });
    expect(w).not.toHaveProperty("OR");
    expect(w.AND).toEqual(
      expect.arrayContaining([
        { entity: "Invoice" },
        expect.objectContaining({ OR: expect.any(Array) }),
      ]),
    );
    const kw = (w.AND as Array<{ OR?: unknown }>).find((x) => Array.isArray(x.OR));
    expect(kw).toBeDefined();
    expect(kw?.OR).toHaveLength(5);
  });

  it("支持 requestId 与 dictCategory（路径在 after.category）", () => {
    const w = buildOperationLogWhere({ requestId: "req-1", dictCategory: "SERVICE_TYPE" });
    expect(w.AND).toEqual(expect.arrayContaining([
      { requestId: "req-1" },
      { entity: "Dictionary" },
      { diff: { path: ["after", "category"], equals: "SERVICE_TYPE" } },
    ]));
  });

  it("preset 与 keyword 的 OR 在 AND 下互不覆盖且 keyword 含 ip", () => {
    const w = buildOperationLogWhere({ preset: "role", keyword: "10.0" });
    expect(w.AND).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: expect.objectContaining({ in: expect.arrayContaining(["ROLE_UPDATE"]) }) }),
      expect.objectContaining({ OR: expect.arrayContaining([{ ip: { contains: "10.0", mode: "insensitive" } }]) }),
    ]));
  });

  it("preset 映射到对应场景条件，all 不产生额外条件", () => {
    expect(buildOperationLogWhere({ preset: "all" })).toEqual({});
    expect(buildOperationLogWhere({ preset: "failure" })).toEqual({ AND: [{ status: "FAILURE" }] });
    expect(buildOperationLogWhere({ preset: "auth" })).toEqual({ AND: [{ entity: "Auth" }] });
    expect(buildOperationLogWhere({ preset: "dict" })).toEqual({ AND: [{ entity: "Dictionary" }] });
    const del = buildOperationLogWhere({ preset: "delete" });
    expect(del.AND).toEqual([
      { action: { in: expect.arrayContaining(["CUSTOMER_SOFT_DELETE", "INVOICE_VOID", "INVOICE_RED_FLUSH"]) } },
    ]);
  });
});

describe("buildOperationLogOrderBy", () => {
  it("缺省:at desc + id desc 兜底", () => {
    expect(buildOperationLogOrderBy({})).toEqual([
      { at: "desc" },
      { id: "desc" },
    ]);
  });

  it("白名单字段:action / entity", () => {
    expect(buildOperationLogOrderBy({ sortBy: "action", sortOrder: "asc" })).toEqual([
      { action: "asc" },
      { id: "asc" },
    ]);
    expect(buildOperationLogOrderBy({ sortBy: "entity", sortOrder: "desc" })).toEqual([
      { entity: "desc" },
      { id: "desc" },
    ]);
  });

  it("非法/缺省值回退 at desc", () => {
    expect(
      buildOperationLogOrderBy({ sortBy: "actorId" as never, sortOrder: "asc" }),
    ).toEqual([{ at: "asc" }, { id: "asc" }]);
    expect(buildOperationLogOrderBy({ sortBy: "at" })).toEqual([
      { at: "desc" },
      { id: "desc" },
    ]);
  });
});
