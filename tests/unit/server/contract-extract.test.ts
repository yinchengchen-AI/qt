import { describe, expect, it } from "vitest";
import { parseContractExtraction } from "@/server/services/ai/contract-extract";
import type { OcrPage } from "@/server/services/ai/grounding";

const pages: OcrPage[] = [
  { page: 1, text: "甲方（委托方）：杭州华安装备制造有限公司\n统一社会信用代码：91330100MA27ABCD12\n乙方（服务方）：杭州企泰安全科技有限公司\n合同编号：QT-HT-2026-0888\n合同名称：2026年度安全培训服务合同" },
  { page: 2, text: "服务内容：安全培训\n签订日期：2026年3月8日\n服务期限：2026年4月1日至2027年3月31日\n合同含税总价：人民币 106,000 元，增值税税率 6%" },
  { page: 3, text: "付款方式：合同签订后预付30%，验收合格后支付剩余70%款项。\n续签约定：本合同到期自动顺延一年。" }
];

function validRaw(): Record<string, unknown> {
  return {
    partyAName: { value: "杭州华安装备制造有限公司", evidence: { page: 1, quote: "甲方（委托方）：杭州华安装备制造有限公司" } },
    partyBName: { value: "杭州企泰安全科技有限公司", evidence: { page: 1, quote: "乙方（服务方）：杭州企泰安全科技有限公司" } },
    partyACreditCode: { value: "91330100MA27ABCD12", evidence: { page: 1, quote: "统一社会信用代码：91330100MA27ABCD12" } },
    partyBCreditCode: null,
    contractNo: { value: "QT-HT-2026-0888", evidence: { page: 1, quote: "合同编号：QT-HT-2026-0888" } },
    title: { value: "2026年度安全培训服务合同", evidence: { page: 1, quote: "合同名称：2026年度安全培训服务合同" } },
    serviceTypeText: { value: "安全培训", evidence: { page: 2, quote: "服务内容：安全培训" } },
    serviceTypeCode: { value: "SAFETY_TRAIN", evidence: { page: 2, quote: "服务内容：安全培训" } },
    signDate: { value: "2026-03-08", evidence: { page: 2, quote: "签订日期：2026年3月8日" } },
    startDate: { value: "2026-04-01", evidence: { page: 2, quote: "服务期限：2026年4月1日至2027年3月31日" } },
    endDate: { value: "2027-03-31", evidence: { page: 2, quote: "服务期限：2026年4月1日至2027年3月31日" } },
    durationText: null,
    totalAmount: { value: "106000", evidence: { page: 2, quote: "合同含税总价：人民币 106,000 元，增值税税率 6%" } },
    taxRatePercent: { value: "6", evidence: { page: 2, quote: "合同含税总价：人民币 106,000 元，增值税税率 6%" } },
    amountBasis: { value: "TAX_INCLUSIVE", evidence: { page: 2, quote: "合同含税总价：人民币 106,000 元，增值税税率 6%" } },
    currency: { value: "CNY", evidence: { page: 2, quote: "合同含税总价：人民币 106,000 元" } },
    paymentCadence: { value: "MILESTONE", evidence: { page: 3, quote: "付款方式：合同签订后预付30%，验收合格后支付剩余70%款项。" } },
    paymentSummary: { value: "合同签订后预付30%，验收合格后支付剩余70%款项", evidence: { page: 3, quote: "付款方式：合同签订后预付30%，验收合格后支付剩余70%款项。" } },
    paymentMilestones: [
      { label: "预付款", ratioOrAmountText: "30%", conditionText: "合同签订后", evidence: { page: 3, quote: "合同签订后预付30%，验收合格后支付剩余70%款项" } }
    ],
    renewal: { mode: "AUTO_RENEW", noticePeriodText: null, summary: "本合同到期自动顺延一年", evidence: { page: 3, quote: "续签约定：本合同到期自动顺延一年。" } },
    clauses: [{ category: "BREACH", evidence: { page: 3, quote: "合同签订后预付30%，验收合格后支付剩余70%款项" } }]
  };
}

describe("parseContractExtraction 硬核验", () => {
  it("合法合成合同全部关键字段保留", () => {
    const ex = parseContractExtraction(JSON.stringify(validRaw()), pages, ["SAFETY_TRAIN", "OTHER"]);
    expect(ex.partyAName?.value).toBe("杭州华安装备制造有限公司");
    expect(ex.partyBName?.value).toBe("杭州企泰安全科技有限公司");
    expect(ex.totalAmount).toMatchObject({ value: "106000" });
    expect(ex.taxRatePercent?.value).toBe("6");
    expect(ex.serviceTypeCode?.value).toBe("SAFETY_TRAIN");
    expect(ex.paymentCadence.value).toBe("MILESTONE");
    expect(ex.renewal?.mode).toBe("AUTO_RENEW");
  });

  it("值与引文金额/日期不符或页码编造时剔除该字段, 保留其他已核验项", () => {
    const raw = validRaw() as ReturnType<typeof validRaw> & Record<string, unknown>;
    raw.totalAmount = { value: "60000", evidence: { page: 2, quote: "合同含税总价：人民币 106,000 元" } };
    raw.signDate = { value: "2026-03-08", evidence: { page: 99, quote: "签订日期：2026年3月8日" } };
    raw.serviceTypeCode = { value: "INVENTED_CODE", evidence: null };
    const ex = parseContractExtraction(JSON.stringify(raw), pages, ["SAFETY_TRAIN", "OTHER"]);
    expect(ex.totalAmount).toBeNull();
    expect(ex.signDate).toBeNull();
    expect(ex.serviceTypeCode).toBeNull();
    expect(ex.partyAName).not.toBeNull();
    expect(ex.endDate?.value).toBe("2027-03-31");
  });

  it("非激活服务类型 code 被拒绝, 文本 value 非原词被拒绝", () => {
    const raw = validRaw();
    raw.serviceTypeCode = { value: "BREACH", evidence: { page: 2, quote: "服务内容：安全培训" } }; // 不在给定激活集合
    raw.partyAName = { value: "浙江华安集团", evidence: { page: 1, quote: "甲方（委托方）：杭州华安装备制造有限公司" } };
    const ex = parseContractExtraction(JSON.stringify(raw), pages, ["SAFETY_TRAIN"]);
    expect(ex.serviceTypeCode).toBeNull();
    expect(ex.partyAName).toBeNull();
  });

  it("模型夹带额外工具字段 (.strict()) 直接抛错交由修复重试", () => {
    const raw = { ...validRaw(), toolCalls: [{ name: "web_search", arguments: "秘密" }] };
    expect(() => parseContractExtraction(JSON.stringify(raw), pages, ["SAFETY_TRAIN"])).toThrow();
  });

  it("非空候选全部未通过核验时抛错以触发一次纠正重试", () => {
    const raw = validRaw();
    raw.partyAName = { value: "杭州华安装备制造有限公司", evidence: { page: 99, quote: "甲方（委托方）：杭州华安装备制造有限公司" } };
    raw.totalAmount = { value: "106000", evidence: { page: 99, quote: "合同含税总价：人民币 106,000 元" } };
    raw.contractNo = null;
    raw.title = null;
    raw.serviceTypeCode = null;
    raw.serviceTypeText = null;
    raw.partyBName = null;
    raw.partyACreditCode = null;
    raw.signDate = null;
    raw.startDate = null;
    raw.endDate = null;
    raw.taxRatePercent = null;
    raw.paymentMilestones = [];
    raw.clauses = [];
    raw.paymentSummary = null;
    raw.renewal = null;
    expect(() => parseContractExtraction(JSON.stringify(raw), pages, ["SAFETY_TRAIN"])).toThrow("未通过原文核验");
  });
});
