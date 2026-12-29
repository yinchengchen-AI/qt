import { describe, it, expect } from "vitest";
import { extractResidualKeyword, parseNaturalLanguageQuery } from "@/server/services/search/natural-language-search";
import { buildNlPlan } from "@/server/services/search";
import { businessIsoDate } from "@/lib/shared/business-date";

const NOW = new Date("2026-08-16T04:00:00.000Z"); // 东八区周日 12:00

describe("extractResidualKeyword 残余关键词提取", () => {
  it("纯结构化查询无残余", () => {
    expect(extractResidualKeyword("找去年Q3的合同")).toBe("");
    expect(extractResidualKeyword("本月大额合同")).toBe("");
    expect(extractResidualKeyword("本月活跃合同")).toBe("");
  });

  it("保留业务关键词且不剥品牌内部的'的'", () => {
    expect(extractResidualKeyword("本月企泰的合同")).toBe("企泰");
    expect(extractResidualKeyword("去年Q3的企泰合同")).toBe("企泰");
    expect(extractResidualKeyword("美的集团的合同")).toBe("美的集团");
    expect(extractResidualKeyword("帮我查一下本月所有合同")).toBe("");
  });
});

describe("时间与金额确定性边界", () => {
  it("去年Q3 优先生效为 2025Q3 而不是整个去年", () => {
    const p = parseNaturalLanguageQuery("找去年Q3的合同", NOW);
    expect(p.timeRange?.label).toBe("2025年Q3");
    expect(businessIsoDate(p.timeRange!.from)).toBe("2025-07-01");
    expect(businessIsoDate(p.timeRange!.to)).toBe("2025-09-30");
  });

  it("周日查本周仍是周一到周日且不跨到下周", () => {
    const p = parseNaturalLanguageQuery("本周合同", NOW);
    expect(businessIsoDate(p.timeRange!.from)).toBe("2026-08-10");
    expect(businessIsoDate(p.timeRange!.to)).toBe("2026-08-16");
  });

  it("裸 50万 为精确值不再乘 1.5, 比较/区间/左右分别映射", () => {
    expect(parseNaturalLanguageQuery("50万合同", NOW).amountRange).toMatchObject({ min: 500_000, max: 500_000 });
    expect(parseNaturalLanguageQuery("超过50万合同", NOW).amountRange).toMatchObject({ min: 500_000, exclusiveMin: true });
    expect(parseNaturalLanguageQuery("50万到100万合同", NOW).amountRange).toMatchObject({ min: 500_000, max: 1_000_000 });
    expect(parseNaturalLanguageQuery("50万左右合同", NOW).amountRange).toMatchObject({ min: 450_000, max: 550_000 });
  });
});

describe("buildNlPlan 自然语言检索计划", () => {
  it("无结构化条件返回 null", () => {
    expect(buildNlPlan("企泰客户")).toBeNull();
    expect(buildNlPlan("HT-2026-001")).toBeNull();
    expect(buildNlPlan("企泰合同")).toBeNull();
  });

  it("时间+金额+类别只查合同组并回显", () => {
    const plan = buildNlPlan("本月大额合同")!;
    expect(plan.echo).toMatchObject({ category: "contract", timeLabel: "本月", amountLabel: "10万-100万" });
    expect(plan.wheres.contract).toBeDefined();
    expect(plan.wheres.customer).toBeUndefined();
  });

  it("残余关键词进 OR 且 LIKE 通配符转义", () => {
    const plan = buildNlPlan("本月 企_泰 合同")!;
    expect(plan.echo.keyword).toBe("企_泰");
    const where = plan.wheres.contract as { OR?: Array<{ OR: Array<{ title?: { contains: string } }> }> };
    expect(where.OR?.[0]?.OR?.[0]?.title?.contains).toBe("企\\_泰");
  });

  it("合同专属状态遇到发票类别时不静默删状态产生假命中", () => {
    const plan = buildNlPlan("本月活跃发票")!;
    expect(plan.wheres.invoice).toBeUndefined();
    expect(plan.wheres.contract).toBeUndefined();
  });

  it("发票/回款自己的状态词映射到本域状态值", () => {
    expect(buildNlPlan("本月草稿发票")!.wheres.invoice).toMatchObject({ status: { in: ["DRAFT"] } });
    expect(buildNlPlan("本月已回款")!.wheres.payment).toMatchObject({ status: { in: ["CONFIRMED"] } });
  });

  it("无状态词时保留原有跨类别计划", () => {
    const plan = buildNlPlan("本月大额")!;
    expect(plan.wheres.customer).toBeDefined();
    expect(plan.wheres.contract).toBeDefined();
    expect(plan.wheres.invoice).toBeDefined();
    expect(plan.wheres.payment).toBeDefined();
  });
});
