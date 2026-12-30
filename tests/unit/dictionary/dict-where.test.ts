import { describe, it, expect } from "vitest";
import { buildOperationLogWhere } from "@/server/services/admin/operation-log";

describe("buildOperationLogWhere dictCategory", () => {
  it("生成 after.category JSON 路径条件", () => {
    const w = buildOperationLogWhere({ dictCategory: "CUSTOMER_INDUSTRY", action: "DICTIONARY_UPDATE" });
    expect(w.action).toBeUndefined();
    expect(Array.isArray(w.AND)).toBe(true);
    expect(w.AND).toEqual(expect.arrayContaining([
      { action: "DICTIONARY_UPDATE" },
      { entity: "Dictionary" },
      { diff: { path: ["after", "category"], equals: "CUSTOMER_INDUSTRY" } },
    ]));
  });

  it("dictCategory 未传或为空字符串时不改变原有 where 结构", () => {
    expect(buildOperationLogWhere({})).toEqual({});
    expect(buildOperationLogWhere({ dictCategory: "" })).toEqual({});
    expect(buildOperationLogWhere({ action: "DICTIONARY_UPDATE", dictCategory: undefined })).toEqual({
      AND: [{ action: "DICTIONARY_UPDATE" }],
    });
  });

  it("dictCategory 与 keyword 过滤并存时互不覆盖", () => {
    const w = buildOperationLogWhere({ dictCategory: "SERVICE_TYPE", keyword: "abc" });
    expect(w).not.toHaveProperty("OR");
    expect(w.AND).toEqual(expect.arrayContaining([
      { entity: "Dictionary" },
      { diff: { path: ["after", "category"], equals: "SERVICE_TYPE" } },
    ]));
    const kw = (w.AND as Array<{ OR?: unknown }>).find((x) => Array.isArray(x.OR));
    expect(kw).toBeDefined();
    expect(kw?.OR).toHaveLength(5);
    expect(kw?.OR).toEqual(expect.arrayContaining([
      { entityId: { contains: "abc", mode: "insensitive" } },
      { ip: { contains: "abc", mode: "insensitive" } },
    ]));
  });
});
