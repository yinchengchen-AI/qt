import { describe, it, expect } from "vitest";
import { reduceRouteStack, type RouteNavMode } from "@/lib/client/route-history";

describe("SPA 应用内路由栈", () => {
  it("工作台 SPA push 详情后可安全 back；直达详情无内部栈时走 fallback", () => {
    let stack = reduceRouteStack([], "init", "/dashboard");
    expect(stack.length).toBe(1);
    stack = reduceRouteStack(stack, "push", "/customers/c1");
    expect(stack).toEqual(["/dashboard", "/customers/c1"]);

    const direct = reduceRouteStack([], "init", "/customers/c1");
    expect(direct).toEqual(["/customers/c1"]);
  });

  it("replace 替换栈顶；pop 回到已存在路径时截断后续记录", () => {
    const events: Array<[RouteNavMode, string]> = [
      ["push", "/customers"],
      ["push", "/customers/new"],
      ["replace", "/customers/c1"],
      ["push", "/invoices/new"]
    ];
    let s = reduceRouteStack(["/customers"], "init", "/customers");
    for (const [mode, url] of events) s = reduceRouteStack(s, mode, url);
    expect(s).toEqual(["/customers", "/customers/c1", "/invoices/new"]);
    s = reduceRouteStack(s, "pop", "/customers/c1");
    expect(s).toEqual(["/customers", "/customers/c1"]);
  });
});
