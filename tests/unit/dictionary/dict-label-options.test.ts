import { describe, it, expect } from "vitest";
import {
  resolveDictLabel,
  withInactiveCurrentOption,
  appendDisabledOptionToGroups
} from "@/lib/shared/dict-options";

describe("resolveDictLabel", () => {
  it("优先使用 labelMap（含已停用项的新 label），不调用 fallback", () => {
    const map = { OFF_1: "历史已停用中文名", RENAMED: "重命名后的名称" };
    expect(resolveDictLabel("OFF_1", map, () => "静态名")).toBe("历史已停用中文名");
    expect(resolveDictLabel("RENAMED", map, () => "旧静态名")).toBe("重命名后的名称");
  });

  it("labelMap 未命中时回退 fallback，再回退原 code", () => {
    const map = { OFF_1: "历史已停用中文名" };
    expect(resolveDictLabel("ACTIVE_1", map, (c) => (c === "ACTIVE_1" ? "静态名" : c))).toBe("静态名");
    expect(resolveDictLabel("UNKNOWN", {}, () => "静态名")).toBe("静态名");
    expect(resolveDictLabel("UNKNOWN", {}, (c) => c)).toBe("UNKNOWN");
    expect(resolveDictLabel("UNKNOWN", {})).toBe("UNKNOWN");
  });

  it("空值（null / undefined / 空字符串）统一返回 —", () => {
    expect(resolveDictLabel(null, {})).toBe("—");
    expect(resolveDictLabel(undefined, { "": "不应命中" })).toBe("—");
    expect(resolveDictLabel("", { "": "不应命中" }, () => "静态名")).toBe("—");
  });
});

describe("withInactiveCurrentOption", () => {
  it("当前值不在启用 options 且 labelMap 有名称时，追加 disabled 展示项且不修改入参", () => {
    const opts = [{ value: "A", label: "启用A" }];
    const snapshot = [...opts];
    const merged = withInactiveCurrentOption(opts, "B", { B: "旧值B" });
    expect(merged).toHaveLength(2);
    expect(merged).not.toBe(opts);
    expect(merged[0]).toBe(opts[0]);
    expect(merged[1]).toEqual({ value: "B", label: "旧值B（已停用）", disabled: true });
    expect(opts).toEqual(snapshot);
    expect(opts).toHaveLength(1);
  });

  it("currentValue 为空时原样返回 options 引用", () => {
    const opts = [{ value: "A", label: "启用A" }];
    expect(withInactiveCurrentOption(opts, undefined, { A: "启用A" })).toBe(opts);
    expect(withInactiveCurrentOption(opts, null, { A: "启用A" })).toBe(opts);
    expect(withInactiveCurrentOption(opts, "", { "": "空" })).toBe(opts);
  });

  it("currentValue 已在 options 中时原样返回且不产生重复项", () => {
    const opts = [{ value: "A", label: "启用A" }];
    const merged = withInactiveCurrentOption(opts, "A", { A: "旧名A" });
    expect(merged).toBe(opts);
    expect(merged).toHaveLength(1);
  });

  it("labelMap 无当前值 label（或为空串）时原样返回 options", () => {
    const opts = [{ value: "A", label: "启用A" }];
    expect(withInactiveCurrentOption(opts, "NEW", {})).toBe(opts);
    expect(withInactiveCurrentOption(opts, "EMPTY", { EMPTY: "" })).toBe(opts);
  });
});

describe("appendDisabledOptionToGroups", () => {
  const labelMap = { OFF_1: "已停用类型", ACTIVE_1: "启用类型" };

  it("追加到第一个分组的 options 末尾，且不修改原 groups / options 引用与内容", () => {
    const groups = [
      { label: "系统服务类型", options: [{ value: "ACTIVE_1", label: "启用类型" }] },
      { label: "历史服务类型", options: [{ value: "LEGACY-1", label: "风险管控" }] }
    ];
    const originalFirstGroup = groups[0]!;
    const originalFirstOptions = groups[0]!.options;
    const result = appendDisabledOptionToGroups(groups, labelMap, "OFF_1");

    expect(result).not.toBe(groups);
    expect(result).toHaveLength(2);
    expect(result[0]).not.toBe(originalFirstGroup);
    expect(result[0]!.label).toBe("系统服务类型");
    expect(result[0]!.options).not.toBe(originalFirstOptions);
    expect(result[0]!.options).toHaveLength(2);
    expect(result[0]!.options[1]).toEqual({
      value: "OFF_1",
      label: "已停用类型（已停用）",
      disabled: true
    });
    expect(result[1]).toBe(groups[1]);

    // 原对象未被篡改
    expect(groups[0]).toBe(originalFirstGroup);
    expect(groups[0]!.options).toBe(originalFirstOptions);
    expect(originalFirstOptions).toHaveLength(1);
  });

  it("groups 为空数组且 labelMap 有当前值时，返回仅含该选项的单分组新数组", () => {
    const empty: Array<{ label: string; options: Array<{ value: string; label: string; disabled?: boolean }> }> = [];
    const result = appendDisabledOptionToGroups(empty, labelMap, "OFF_1");
    expect(result).not.toBe(empty);
    expect(result).toHaveLength(1);
    expect(result[0]!.options).toEqual([
      { value: "OFF_1", label: "已停用类型（已停用）", disabled: true }
    ]);
    expect(empty).toHaveLength(0);
  });

  it("currentValue 为空时原样返回 groups（含空数组）", () => {
    const groups = [{ label: "G1", options: [{ value: "A", label: "甲" }] }];
    expect(appendDisabledOptionToGroups(groups, labelMap, null)).toBe(groups);
    expect(appendDisabledOptionToGroups(groups, labelMap, undefined)).toBe(groups);
    expect(appendDisabledOptionToGroups(groups, labelMap, "")).toBe(groups);

    const empty: typeof groups = [];
    expect(appendDisabledOptionToGroups(empty, labelMap, undefined)).toBe(empty);
  });

  it("currentValue 已存在于任意分组（第一个或后续分组）时原样返回且不重复追加", () => {
    const groups = [
      { label: "G1", options: [{ value: "ACTIVE_1", label: "启用类型" }] },
      { label: "G2", options: [{ value: "LEGACY-1", label: "风险管控" }] }
    ];
    expect(appendDisabledOptionToGroups(groups, labelMap, "ACTIVE_1")).toBe(groups);
    expect(appendDisabledOptionToGroups(groups, { ...labelMap, "LEGACY-1": "风险管控" }, "LEGACY-1")).toBe(groups);
  });

  it("labelMap 无当前值 label 时原样返回 groups", () => {
    const groups = [{ label: "G1", options: [{ value: "A", label: "甲" }] }];
    expect(appendDisabledOptionToGroups(groups, labelMap, "UNKNOWN")).toBe(groups);
  });
});
