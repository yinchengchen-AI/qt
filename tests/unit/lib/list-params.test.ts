// ProTable 搜索参数 → 列表/导出查询参数的纯转换 (lib/shared/list-params.ts)
// 锁三类行为:
//   1) valueType:"dateRange" 的 [start, end] 数组被拆成 From/To 两个标量, 虚拟数组键不进入查询参数
//   2) 开关类筛选 (如"显示系统预建计划") 统一序列化为显式 "true"/"false" 字符串
//      (绝不允许把数组或 boolean 直接 String() 进 URL)
//   3) stripKeys 删除虚拟键不改动其余标量
import { describe, it, expect } from "vitest";
import { splitDateRangeValue, boolFlagParam, stripKeys } from "@/lib/shared/list-params";

describe("splitDateRangeValue - dateRange 数组拆成 From/To 标量", () => {
  it("[start, end] 元组拆成 from/to 字符串", () => {
    expect(splitDateRangeValue(["2026-01-01", "2026-01-31"])).toEqual({
      from: "2026-01-01",
      to: "2026-01-31"
    });
  });

  it("非数组输入 (undefined / 单字符串) 返回空对象", () => {
    expect(splitDateRangeValue(undefined)).toEqual({});
    expect(splitDateRangeValue("2026-01-01")).toEqual({});
    expect(splitDateRangeValue(null)).toEqual({});
  });

  it("数组内空串/非字符串被丢弃", () => {
    expect(splitDateRangeValue(["", "2026-01-31"])).toEqual({ to: "2026-01-31" });
    expect(splitDateRangeValue([null, undefined])).toEqual({});
  });
});

describe("boolFlagParam - 开关统一序列化为 true/false 字符串", () => {
  it("antd Switch 开 (true) → 'true'", () => {
    expect(boolFlagParam(true)).toBe("true");
  });

  it("antd Switch 关 / 未触碰 (undefined / false) → 'false'", () => {
    expect(boolFlagParam(undefined)).toBe("false");
    expect(boolFlagParam(false)).toBe("false");
  });

  it("兼容字符串 'true'/'1' → 'true', 其余 → 'false'", () => {
    expect(boolFlagParam("true")).toBe("true");
    expect(boolFlagParam("1")).toBe("true");
    expect(boolFlagParam("false")).toBe("false");
    expect(boolFlagParam("yes")).toBe("false");
  });
});

describe("stripKeys - 虚拟键不进入查询参数", () => {
  it("删除 dateRange 虚拟键, 保留 From/To 标量与其余筛选", () => {
    const params = {
      keyword: "abc",
      receivedAtRange: ["2026-01-01", "2026-01-31"],
      receivedAtFrom: "2026-01-01",
      receivedAtTo: "2026-01-31",
      includeSystemPlans: "false"
    };
    const out = stripKeys(params, ["receivedAtRange"]);
    expect(out).not.toHaveProperty("receivedAtRange");
    expect(out.receivedAtFrom).toBe("2026-01-01");
    expect(out.receivedAtTo).toBe("2026-01-31");
    expect(out.keyword).toBe("abc");
    expect(out.includeSystemPlans).toBe("false");
  });

  it("不修改入参对象 (返回新对象)", () => {
    const params = { a: 1, virt: [1, 2] };
    const out = stripKeys(params, ["virt"]);
    expect(params.virt).toEqual([1, 2]);
    expect(out).not.toHaveProperty("virt");
  });
});
