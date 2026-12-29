import { describe, expect, it } from "vitest";
import {
  cleanOcrPageText,
  quoteSupportsAmount,
  quoteSupportsDate,
  quoteSupportsPercent,
  renderFactTemplate,
  scrubFreeText,
  verifyEvidence,
  type OcrPage
} from "@/server/services/ai/grounding";
import { businessIsoDate, parseIsoDateOnly } from "@/lib/shared/business-date";

const pages: OcrPage[] = [
  { page: 1, text: "合同总额：人民币 50,000 元（含税）。\n签订日期：2026年3月8日\n税率：6%。\n合同编号：HT-2026-0088" }
];

describe("OCR 清洗与证据引文核验", () => {
  it("去除 ref/box 标签但保留正文文本", () => {
    const raw = "<｜ref｜>Title<｜/ref｜><｜box｜>[[52, 40, 948, 96]]<｜/box｜><｜ref｜>合同正文<｜/ref｜><｜box｜>[[1,2,3,4]]<｜/box｜>";
    expect(cleanOcrPageText(raw)).toBe("Title合同正文");
  });

  it("剥除上游 OCR 的 LaTeX 转义 (\\(6\\%\\) / 50\\,000) 后百分比与金额核验通过", () => {
    const cleaned = cleanOcrPageText("税率 \\(6\\%\\)，金额 50\\,000 元");
    expect(cleaned).toBe("税率 6%，金额 50,000 元");
    expect(quoteSupportsPercent("VAT Rate: \\(6\\%\\)", "6")).toBe(true);
    expect(quoteSupportsPercent(cleaned, "6")).toBe(true);
    expect(quoteSupportsAmount("金额 50\\,000 元", "50000")).toBe(true);
  });

  it("连续子串允许空白差异, 拒绝错页/编造/过短引文", () => {
    expect(verifyEvidence(pages, { page: 1, quote: "合同总额： 人民币 50,000 元" })).toBeTruthy();
    expect(verifyEvidence(pages, { page: 2, quote: "合同总额：人民币 50,000 元" })).toBeNull();
    expect(verifyEvidence(pages, { page: 1, quote: "合同总额：人民币 60,000 元" })).toBeNull();
    expect(verifyEvidence(pages, { page: 1, quote: "税率" })).toBeNull();
  });

  it("字段值必须与引文中的金额/日期/税率一致", () => {
    expect(quoteSupportsAmount("合同含税总价为人民币伍万元整（¥50,000.00）", "50000")).toBe(true);
    expect(quoteSupportsAmount("5万元整", "50000")).toBe(true);
    expect(quoteSupportsAmount("合同签订于2026年", "2026")).toBe(false);
    expect(quoteSupportsAmount("金额 50,000 元", "60000")).toBe(false);
    expect(quoteSupportsDate("签订日期：2026年3月8日", "2026-03-08")).toBe(true);
    expect(quoteSupportsDate("签订日期：2026年3月8日", "2026-03-09")).toBe(false);
    expect(quoteSupportsPercent("增值税税率 6%", "6")).toBe(true);
    expect(quoteSupportsPercent("增值税税率 6%", "9")).toBe(false);
  });
});

describe("事实占位符模板与脱敏", () => {
  const facts = { CONTRACT_AMOUNT: { label: "合同额", valueText: "¥50,000.00" }, DATE: { label: "止期", valueText: "2026-03-08" } };

  it("替换已知占位符并返回引用 key", () => {
    const r = renderFactTemplate("合同额 {{fact:CONTRACT_AMOUNT}}，止期 {{fact:DATE}}", facts);
    expect(r.text).toBe("合同额 ¥50,000.00，止期 2026-03-08");
    expect(r.factKeys).toEqual(["CONTRACT_AMOUNT", "DATE"]);
  });

  it("拒绝占位符之外的数字、未知 key 或未闭合括号", () => {
    expect(() => renderFactTemplate("合同额 6 万元", facts)).toThrow();
    expect(() => renderFactTemplate("合同额 {{fact:UNKNOWN_KEY}}", facts)).toThrow();
    expect(() => renderFactTemplate("合同额 {{fact:CONTRACT_AMOUNT", facts)).toThrow();
  });

  it("数据库附加自由文本脱敏且合同号不受影响", () => {
    const s = scrubFreeText("联系 13812345678，账号 6222021234567890123，身份证 330106199001011234，邮箱 a@b.com，合同 HT-2026-0088");
    expect(s).not.toContain("13812345678");
    expect(s).not.toContain("6222021234567890123");
    expect(s).not.toContain("330106199001011234");
    expect(s).not.toContain("a@b.com");
    expect(s).toContain("HT-2026-0088");
  });
});

describe("东八区业务日历", () => {
  it("跨 UTC 零点日期与非法日期校验正确", () => {
    expect(businessIsoDate(new Date("2026-12-31T16:30:00.000Z"))).toBe("2027-01-01");
    expect(parseIsoDateOnly("2026-02-30")).toBeNull();
    expect(parseIsoDateOnly("2026-03-08")).toEqual({ year: 2026, month: 3, day: 8 });
  });
});
