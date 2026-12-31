import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DEEPSEEK_API_KEY = "test-key";
  delete process.env.DEEPSEEK_MODEL;
});

const logs = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    systemConfig: { findMany: vi.fn(async () => []) },
    aiResponseCache: { findUnique: async () => null, update: async () => ({}), upsert: async () => ({}) },
    aiUsageLog: {
      aggregate: async () => ({ _sum: { costEstimate: null } }),
      create: async (args: { data: Record<string, unknown> }) => { logs.push(args.data); return { id: `log-${logs.length}` }; }
    }
  }
}));

vi.mock("@/server/services/ai/budget", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/services/ai/budget")>();
  return { ...mod, recordBudgetWarningIfCrossed: vi.fn(async () => {}) };
});

import { buildBusinessFactMap, buildBusinessReportPayload, generateBusinessReport, generateLLMReport, generateLocalSummary } from "@/server/services/ai/report-generation";
import { annualSummaryFixture } from "@/tests/fixtures/annual-summary";
import type { BusinessReportData } from "@/server/services/statistics/business-report-data";
import { businessReportDataFixture as fixture, reportOptions as options } from "@/tests/fixtures/business-report";

function mockFetchSequence(contents: string[]) {
  let idx = 0;
  const fn = vi.fn().mockImplementation(async () => {
    const content = contents[Math.min(idx, contents.length - 1)]!;
    idx += 1;
    return new Response(JSON.stringify({
      model: "deepseek-flash",
      choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 200, completion_tokens: 60 }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  vi.stubEnv("DEEPSEEK_API_KEY", "test-key");
  vi.stubEnv("DEEPSEEK_BUSINESS_REPORT_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_ENABLED", "true");
  logs.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("AI 经营报告 (事实占位符版)", () => {
  it("规则摘要使用输入数字并明确 LOCAL", () => {
    const report = generateLocalSummary(fixture, new Date("2026-11-01T00:00:00.000Z"));
    expect(report).toMatchObject({ source: "LOCAL", model: null });
    expect(report.summary).toContain("1000.00");
    expect(report.summary).toContain("260.00");
    expect(report.summary).toContain("180.00");
  });

  it("非年度事实目录剔除跨周期流量比值，统一提供互斥时点应收事实", () => {
    const facts = buildBusinessFactMap(fixture);
    expect(facts.UNPAID_AMOUNT).toBeUndefined();
    expect(facts.INVOICE_RATE).toBeUndefined();
    expect(facts.PAYMENT_RATE).toBeUndefined();
    expect(facts.RECEIVABLE_TOTAL).toEqual({ label: "当前未收发票余额", valueText: "¥260.00" });
    expect(facts.OVERDUE_TOTAL).toEqual({ label: "当前逾期应收余额", valueText: "¥180.00" });
    expect(facts.NOT_DUE_TOTAL).toEqual({ label: "当前未到期应收余额", valueText: "¥60.00" });
    expect(facts.OVERDUE_RATIO?.valueText).toBe("69.23%");
  });

  it("AI 输出使用占位符: 正常渲染并带引用事实与本次 usageLogId", async () => {
    mockFetchSequence([JSON.stringify({
      summary: "本期合同额为 {{fact:CONTRACT_AMOUNT}}，逾期占比为 {{fact:OVERDUE_RATIO}}。",
      keyFindings: ["长期应收占比为 {{fact:OVER90_RATIO}}，账龄结构需关注"],
      recommendations: ["优先跟进已开票未回款合同"]
    })]);
    const report = await generateLLMReport(fixture, options);
    expect(report.source).toBe("AI");
    expect(report.summary).toContain("¥1,000.00");
    expect(report.summary).toContain("69.23%");
    expect(report.usageLogId).toBe("log-1");
    expect(report.evidenceFacts?.map((f) => f.key)).toEqual(expect.arrayContaining(["CONTRACT_AMOUNT", "OVERDUE_RATIO", "OVER90_RATIO"]));
  });

  it("prompt 只含日历区间与事实目录, 不含客户名/员工名/私有大表字段", async () => {
    const fn = mockFetchSequence([JSON.stringify({
      summary: "合同额 {{fact:CONTRACT_AMOUNT}}",
      keyFindings: ["逾期占比 {{fact:OVERDUE_RATIO}}"],
      recommendations: ["保持跟进"]
    })]);
    await generateLLMReport(fixture, options);
    const prompt = String(fn.mock.calls[0]![1]?.body);
    expect(prompt).not.toContain("topCustomers");
    expect(prompt).not.toContain("topRanking");
    expect(prompt).not.toContain("PRIVATE-001");
    expect(prompt).not.toContain("i-private");
  });

  it("同一日历日不同时刻产生相同 payload", () => {
    const morning = { ...fixture, range: { ...fixture.range, to: new Date("2026-10-31T01:00:00.000Z") } };
    const afternoon = { ...fixture, range: { ...fixture.range, to: new Date("2026-10-31T08:00:00.000Z") } };
    expect(buildBusinessReportPayload(morning)).toEqual(buildBusinessReportPayload(afternoon));
  });

  it("模型夹带裸数字时纠正重试仍失败则明确回退 LOCAL, 不伪装 AI 成功", async () => {
    const fn = mockFetchSequence([JSON.stringify({
      summary: "合同额 999999 元", keyFindings: ["发现"], recommendations: ["复核"]
    })]);
    const report = await generateBusinessReport(fixture, options);
    expect(report.source).toBe("LOCAL");
    expect(report.notice).toContain("事实占位符校验");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(logs.filter((l) => l.status === "FAILURE")).toHaveLength(2);
  });

  it.each([
    ["非法 JSON", "not json"],
    ["空发现", JSON.stringify({ summary: "摘要 {{fact:CONTRACT_AMOUNT}}", keyFindings: [], recommendations: ["建议"] })],
    ["超长摘要", JSON.stringify({ summary: "长".repeat(1001), keyFindings: ["{{fact:CONTRACT_AMOUNT}}"], recommendations: ["建议"] })]
  ])("%s 时回退 LOCAL", async (_name, content) => {
    mockFetchSequence([content]);
    const report = await generateBusinessReport(fixture, options);
    expect(report.source).toBe("LOCAL");
    expect(report.notice).toBeTruthy();
  });

  it("无 Key 时底层抛 503, 对外服务返回 LOCAL", async () => {
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    await expect(generateLLMReport(fixture, options)).rejects.toMatchObject({ status: 503 });
    const r = await generateBusinessReport(fixture, options);
    expect(r.source).toBe("LOCAL");
    expect(r.notice).toContain("未配置或已停用");
  });
});

describe("年度规则摘要", () => {
  it("包含年度同比与续签发现", () => {
    const annual = annualSummaryFixture();
    const data: BusinessReportData = {
      ...fixture,
      annual: {
        year: annual.year, isCurrentYear: annual.isCurrentYear, previousOverview: annual.previousOverview,
        yoy: annual.yoy, customerStats: annual.customerStats, contractStats: annual.contractStats
      }
    };
    const report = generateLocalSummary(data);
    expect(report.keyFindings.some((item) => item.includes("合同额同比 25%"))).toBe(true);
    expect(report.keyFindings.some((item) => item.includes("续签合同 1 份"))).toBe(true);
  });
});
