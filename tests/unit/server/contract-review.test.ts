import { describe, expect, it } from "vitest";
import { computeConsistencyChecks, parseReviewModelOutput } from "@/server/services/ai/contract-review";
import type { ContractExtraction } from "@/server/services/ai/contract-extract";
import type { FactMap, OcrPage } from "@/server/services/ai/grounding";

const pages: OcrPage[] = [{ page: 1, text: "合同总价款为人民币伍万元整，税率按百分之六执行。本合同到期自动顺延一年。付款前需完成书面验收。" }];
const ev = { page: 1, quote: "合同总价款为人民币伍万元整，税率按百分之六执行。本合同到期自动顺延一年。" };
const ex: ContractExtraction = {
  partyAName: null, partyBName: null, partyACreditCode: null, partyBCreditCode: null, contractNo: null, title: null,
  serviceTypeText: null, serviceTypeCode: null, signDate: { value: "2026-01-03", evidence: ev }, startDate: null,
  endDate: { value: "2026-12-31", evidence: ev }, durationText: null, totalAmount: { value: "50000", evidence: ev }, taxRatePercent: null,
  amountBasis: { value: "TAX_INCLUSIVE", evidence: ev }, currency: { value: "CNY", evidence: ev }, paymentCadence: { value: "UNKNOWN", evidence: null },
  paymentSummary: null, paymentMilestones: [], renewal: { mode: "AUTO_RENEW", noticePeriodText: null, summary: "本合同到期自动顺延一年", evidence: ev }, clauses: []
};

describe("服务端确定性一致性检查", () => {
  it("系统值与已核验原文不符时产生模板解释与证据; 一致时不误报", () => {
    const sys = { contractNo: "SYS-001", totalAmount: "100000", taxRate: "0.06", signDate: new Date("2026-01-01T00:00:00+08:00"), startDate: new Date("2026-01-01T00:00:00+08:00"), endDate: new Date("2026-12-31T00:00:00+08:00"), status: "ACTIVE" };
    const checks = computeConsistencyChecks(ex, sys, new Date("2027-01-05T00:00:00+08:00"));
    const codes = checks.map((c) => c.code);
    expect(codes).toContain("TOTAL_AMOUNT_MISMATCH");
    expect(codes).toContain("DATE_MISMATCH");
    expect(codes).toContain("RENEWAL_DATE_REVIEW");
    for (const c of checks) expect(c.evidence.length).toBeGreaterThan(0);
    const clean = computeConsistencyChecks({ ...ex, totalAmount: { value: "100000", evidence: ev }, signDate: { value: "2026-01-01", evidence: ev }, endDate: null }, sys, new Date("2026-06-01T00:00:00+08:00"));
    expect(clean).toHaveLength(0);
  });
});

describe("parseReviewModelOutput 输出过滤", () => {
  const facts: FactMap = { SYS_TOTAL_AMOUNT: { label: "系统含税合同额", valueText: "¥100,000.00" }, GAP: { label: "缺口", valueText: "¥40,000.00" } };

  it("有效项保留并替换占位符, 无效 focus/draft 单条丢弃不影响整体", () => {
    const raw = {
      summary: "合同金额为 {{fact:SYS_TOTAL_AMOUNT}}，需关注回款安排。",
      focusPoints: [
        { title: "有效重点", detailTemplate: "当前缺口 {{fact:GAP}} 建议跟进", evidence: ev },
        { title: "编造引文", detailTemplate: "没有原文支持", evidence: { page: 1, quote: "这句话根本不在合同里" } },
        { title: "裸数字", detailTemplate: "还有 30 天到期", evidence: ev }
      ],
      drafts: [
        { kind: "PAYMENT", template: "请安排 {{fact:GAP}} 的付款。" },
        { kind: "RENEWAL", template: "请提前 30 天答复。" },
        { kind: "INTERNAL", template: "内部核对合同止期与验收单。" }
      ]
    };
    const r = parseReviewModelOutput(JSON.stringify(raw), pages, facts);
    expect(r.summary).toContain("¥100,000.00");
    expect(r.focusPoints).toHaveLength(1);
    expect(r.drafts.map((d) => d.kind)).toEqual(["PAYMENT", "INTERNAL"]);
  });

  it("全部重点未通过校验时抛错触发修复", () => {
    const raw = { summary: "合同额 {{fact:SYS_TOTAL_AMOUNT}}", focusPoints: [{ title: "坏引文", detailTemplate: "文字", evidence: { page: 2, quote: ev.quote } }], drafts: [] };
    expect(() => parseReviewModelOutput(JSON.stringify(raw), pages, facts)).toThrow();
  });
});
