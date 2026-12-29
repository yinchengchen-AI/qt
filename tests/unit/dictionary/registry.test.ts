import { describe, it, expect } from "vitest";
import { DICT_CATEGORY_SPECS, getDictSpec, isDictEditable } from "@/lib/dictionary/registry";
import { DICT_META } from "@/lib/dictionary/domain";

describe("字典注册表分组", () => {
  it("共 17 个类目，分组数量为 5 可维护 / 10 系统只读 / 2 历史归档", () => {
    const all = Object.values(DICT_CATEGORY_SPECS);
    expect(all).toHaveLength(17);
    expect(all.filter((s) => s.group === "editable")).toHaveLength(5);
    expect(all.filter((s) => s.group === "system")).toHaveLength(10);
    expect(all.filter((s) => s.group === "archived")).toHaveLength(2);
  });

  it("5 个可维护类目均有明确业务字段绑定，其余均无 binding", () => {
    const expectedBindings: Record<string, { model: string; field: string }> = {
      CUSTOMER_INDUSTRY: { model: "customer", field: "industry" },
      CUSTOMER_SOURCE: { model: "customer", field: "sourceChannel" },
      SERVICE_TYPE: { model: "contract", field: "serviceType" },
      EDUCATION_LEVEL: { model: "employeeProfile", field: "education" },
      CONTRACT_TYPE: { model: "employeeProfile", field: "contractType" },
    };
    for (const [cat, spec] of Object.entries(DICT_CATEGORY_SPECS)) {
      if (spec.group === "editable") {
        expect(isDictEditable(cat)).toBe(true);
        expect(spec.binding).toEqual(expectedBindings[cat]);
      } else {
        expect(isDictEditable(cat)).toBe(false);
        expect(spec.binding).toBeUndefined();
        expect(spec.readonly).toBe(true);
      }
    }
  });

  it("跟进方式/结果标记为历史归档，DICT_META 与注册表 readonly 一致", () => {
    expect(getDictSpec("FOLLOW_METHOD")?.deprecated).toBe(true);
    expect(getDictSpec("FOLLOW_RESULT")?.group).toBe("archived");
    for (const cat of Object.keys(DICT_META)) {
      expect(DICT_META[cat]!.readonly).toBe(DICT_CATEGORY_SPECS[cat]?.readonly);
    }
  });
});
