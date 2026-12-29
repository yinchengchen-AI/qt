import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, Contract } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import { setRuntimePermissions, RESOURCE, ACTION } from "@/lib/shared/permissions";

const state = vi.hoisted(() => ({
  customers: [
    { id: "cust-1", name: "杭州华安装备制造有限公司", shortName: "华安装备", code: "C001", unifiedSocialCreditCode: "91330100MA27ABCD12" },
    { id: "cust-2", name: "宁波其他客户有限公司", shortName: null, code: "C002", unifiedSocialCreditCode: "91330200OTHERCODE1" }
  ],
  duplicateNos: [] as string[]
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    dictionary: {
      findMany: async () => [
        { code: "SAFETY_TRAIN", label: "安全培训" },
        { code: "SAFETY_CONSULT", label: "安全咨询" },
        { code: "OTHER", label: "其他" }
      ]
    },
    customer: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        const w = args.where;
        const selectRows = (rows: typeof state.customers) => rows.map((c) => ({ id: c.id, name: c.name, code: c.code }));
        if (w.unifiedSocialCreditCode) return selectRows(state.customers.filter((c) => c.unifiedSocialCreditCode === w.unifiedSocialCreditCode));
        if (w.OR) return selectRows(state.customers.filter((c) => (c.name === (w.OR as Array<Record<string, string>>)[0]?.name) || (c.shortName === (w.OR as Array<Record<string, string>>)[1]?.shortName)));
        if (w.name && typeof (w.name as { contains?: unknown }).contains === "string") {
          const prefix = (w.name as { contains: string }).contains;
          return selectRows(state.customers.filter((c) => c.name.includes(prefix)));
        }
        return [];
      }
    },
    contract: {
      findFirst: async (args: { where: { contractNo?: string } }) => args.where.contractNo && state.duplicateNos.includes(args.where.contractNo) ? { id: "dup-contract" } : null
    }
  }
}));

import { buildPrefillProposal, mapPaymentCadence, mapTaxRatePercent, parseDurationMonths, type ResolvedPrefillTarget } from "@/server/services/ai/contract-prefill";
import type { ContractExtraction, DocumentExtractionBundle } from "@/server/services/ai/contract-extract";

const user: SessionUser = { id: "u1", employeeNo: "S1", name: "测试销售", email: "s@example.com", roleCode: "SALES", permissions: [{ resource: RESOURCE.CUSTOMER, actions: [ACTION.READ] }] };
const ev = (page: number, quote: string) => ({ page, quote });
const vf = (value: string, page = 1, quote = value) => ({ value, evidence: ev(page, quote) });

function baseExtraction(): ContractExtraction {
  return {
    partyAName: vf("杭州华安装备制造有限公司", 1, "甲方（委托方）：杭州华安装备制造有限公司"),
    partyBName: vf("杭州企泰安全科技有限公司", 1, "乙方（服务方）：杭州企泰安全科技有限公司"),
    partyACreditCode: vf("91330100MA27ABCD12", 1, "统一社会信用代码：91330100MA27ABCD12"),
    partyBCreditCode: null,
    contractNo: vf("HT-2026-0999"),
    title: vf("安全培训服务合同"),
    serviceTypeText: vf("安全培训"),
    serviceTypeCode: vf("SAFETY_TRAIN"),
    signDate: vf("2026-01-31"),
    startDate: null,
    endDate: null,
    durationText: vf("自签订之日起一年"),
    totalAmount: vf("10000"),
    taxRatePercent: vf("6"),
    amountBasis: { value: "TAX_EXCLUSIVE", evidence: ev(2, "不含税金额") },
    currency: { value: "CNY", evidence: ev(2, "人民币元") },
    paymentCadence: { value: "MILESTONE", evidence: ev(3, "分两期支付") },
    paymentSummary: vf("分两期支付", 3, "付款方式分两期支付"),
    paymentMilestones: [{ label: "首期", ratioOrAmountText: "50%", conditionText: "签约后", evidence: ev(3, "签约后50%") }],
    renewal: null,
    clauses: []
  };
}

function target(mode: "CREATE" | "EDIT" = "CREATE"): ResolvedPrefillTarget {
  return {
    mode,
    attachment: { id: "att-1", originalName: "合同.pdf" } as unknown as Attachment,
    contract: mode === "EDIT" ? ({ id: "contract-1" } as unknown as Contract) : null
  };
}

function bundle(ex: ContractExtraction): DocumentExtractionBundle {
  return {
    ocr: { id: "ocr-1", attachmentId: "att-1", sha256: "a", textSha256: "b", mimeType: "application/pdf", pageCount: 3, pages: [], cached: true },
    extraction: ex,
    extractionCached: true,
    extractionModel: "deepseek-flash",
    extractionUsageLogId: "log-1"
  };
}

beforeEach(() => {
  state.duplicateNos = [];
  setRuntimePermissions("SALES", [{ resource: RESOURCE.CUSTOMER, actions: [ACTION.READ] }]);
});

describe("纯映射工具", () => {
  it("期限原文解析中文/数字年月, 含糊文本不解析", () => {
    expect(parseDurationMonths("自签订之日起一年")).toBe(12);
    expect(parseDurationMonths("服务期 12个月")).toBe(12);
    expect(parseDurationMonths("服务期十八个月")).toBe(18);
    expect(parseDurationMonths("按项目进度完成")).toBeNull();
  });

  it("税率档位与付款节奏映射严格", () => {
    expect(mapTaxRatePercent("6")).toBe(0.06);
    expect(mapTaxRatePercent("0")).toBe(0);
    expect(mapTaxRatePercent("5")).toBeNull();
    expect(mapPaymentCadence("MILESTONE")).toBe("BY_PHASE");
    expect(mapPaymentCadence("UNKNOWN")).toBeNull();
  });
});

describe("buildPrefillProposal 业务规则", () => {
  it("甲方是客户乙方是本方: 信用代码精确匹配客户, 期限推算月末正确, 含税价 Decimal 推算, 不写分期字段", async () => {
    const p = await buildPrefillProposal(user, target("CREATE"), bundle(baseExtraction()), "task-1");
    const byName = new Map(p.fields.map((f) => [f.name, f]));
    expect(byName.get("customerId")).toMatchObject({ value: "cust-1", applicable: true, source: "EXACT_CREDIT_CODE" });
    expect(byName.get("endDate")).toMatchObject({ value: "2027-01-31", applicable: true, source: "DERIVED_DURATION" });
    expect(byName.get("totalAmount")).toMatchObject({ value: 10600, applicable: true, source: "DERIVED_TAX_GROSS_UP" });
    expect(byName.get("paymentMethod")?.value).toBe("BY_PHASE");
    expect(p.fields.map((f) => String(f.name))).not.toContain("installmentPlan");
    expect(p.referenceOnly.some((r) => r.label.startsWith("付款节点"))).toBe(true);
  });

  it("重复合同编号禁选; 非 CNY 或含税口径不明时不自动填含税总额", async () => {
    state.duplicateNos = ["HT-2026-0999"];
    const p1 = await buildPrefillProposal(user, target("CREATE"), bundle(baseExtraction()), "task-2");
    expect(p1.fields.find((f) => f.name === "contractNo")?.applicable).toBe(false);
    const ex = baseExtraction();
    ex.currency = { value: "OTHER", evidence: ev(2, "USD") };
    const p2 = await buildPrefillProposal(user, target("CREATE"), bundle(ex), "task-3");
    expect(p2.fields.find((f) => f.name === "totalAmount")?.applicable).toBe(false);
  });

  it("EDIT 模式不替换客户", async () => {
    const p = await buildPrefillProposal(user, target("EDIT"), bundle(baseExtraction()), "task-4");
    const cf = p.fields.find((f) => f.name === "customerId")!;
    expect(cf.applicable).toBe(false);
    expect(cf.value).toBeNull();
  });
});
