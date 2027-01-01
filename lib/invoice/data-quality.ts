import { Prisma } from "@prisma/client";

/**
 * 应收账龄口径需要隔离的数据质量问题。
 * DUPLICATE_INVOICE_NO 只打标不隔离, 因此不在该列表里。
 */
export const DQ_AGING_EXCLUDED_CODES = [
  "PENDING_INVOICE_NO",
  "NO_INVOICE_REQUIRED",
  "INVALID_AGING_DATE",
] as const;

export type AgingExcludedIssueCode = (typeof DQ_AGING_EXCLUDED_CODES)[number];

/** 判断某个 issueCode 是否应被账龄主口径隔离。 */
export function isAgingExcludedIssueCode(code: string): boolean {
  return (DQ_AGING_EXCLUDED_CODES as readonly string[]).includes(code);
}

/** 脚本与在线重分类共用的全部四类问题码（含只打标不隔离的 DUPLICATE_INVOICE_NO）。 */
export const DQ_ISSUE_CODES = [
  "PENDING_INVOICE_NO",
  "NO_INVOICE_REQUIRED",
  "INVALID_AGING_DATE",
  "DUPLICATE_INVOICE_NO",
] as const;

export type DqIssueCode = (typeof DQ_ISSUE_CODES)[number];

const OLD_DATE_CUTOFF = new Date("2000-01-01T00:00:00.000Z");

export type DqClassifyInput = {
  invoiceNo: string | null;
  remark: string | null;
  actualIssueDate: Date | null;
  dueDate: Date | null;
};

/** 纯分类函数：规则与原 classify-invoice-dq 脚本完全一致，invoiceNo 兼容 null。 */
export function classifyInvoiceDqIssues(inv: DqClassifyInput): Array<{ code: DqIssueCode; detail: string }> {
  const issues: Array<{ code: DqIssueCode; detail: string }> = [];
  const invoiceNo = inv.invoiceNo ?? "";

  if (invoiceNo.startsWith("0000000")) {
    issues.push({ code: "PENDING_INVOICE_NO", detail: `invoiceNo=${invoiceNo}` });
  }

  const remark = inv.remark ?? "";
  if (/不需要发票|不需要开票|不开票|不开发票|不用发票|对私不开发票|自己开开/.test(remark)) {
    issues.push({ code: "NO_INVOICE_REQUIRED", detail: remark.trim() || "客户不需要发票" });
  }

  if ((inv.actualIssueDate && inv.actualIssueDate < OLD_DATE_CUTOFF) || (inv.dueDate && inv.dueDate < OLD_DATE_CUTOFF)) {
    issues.push({
      code: "INVALID_AGING_DATE",
      detail: `actualIssueDate=${inv.actualIssueDate?.toISOString() ?? "-"}; dueDate=${inv.dueDate?.toISOString() ?? "-"}`,
    });
  }

  if (/-DUP\d*$/.test(invoiceNo) || remark.includes("发票号重复")) {
    issues.push({ code: "DUPLICATE_INVOICE_NO", detail: `invoiceNo=${invoiceNo}` });
  }

  return issues;
}

export type DqPlanInvoice = DqClassifyInput & { id: string; amount: number | string | { toString(): string } };
export type DqExistingIssue = {
  id: string;
  invoiceId: string;
  issueCode: string;
  status: string;
  detail: string | null;
  resolvedAt?: Date | string | null;
};

export type DqPlan = {
  issueRows: number;
  affectedInvoices: number;
  byCode: Record<DqIssueCode, { count: number; amount: number }>;
  toCreate: Array<{ invoiceId: string; issueCode: DqIssueCode; detail: string }>;
  reopenItems: Array<{ id: string; detail: string }>;
  toResolveIds: string[];
  toUpdate: Array<{ id: string; detail: string }>;
  reopenIds: string[];
  createCount: number;
  reopenCount: number;
  autoResolveCount: number;
  updateCount: number;
  unchangedCount: number;
};

/**
 * 纯重分类规划（invoices 为目标范围：deletedAt=null 且 status=ISSUED；existingIssues 为四类码的全部状态记录）：
 *   - 命中且无记录 → toCreate；
 *   - 命中但已 RESOLVED → reopenItems（重新 OPEN 并清 resolvedAt）；
 *   - OPEN 不再命中（含发票已非 ISSUED 的残留 OPEN） → toResolveIds 自动 RESOLVED；
 *   - OPEN 仍命中但 detail 变化或 resolvedAt 非空 → toUpdate（落库时同时清 resolvedAt:null）；完全一致 → unchanged。
 */
export function buildDqPlan(invoices: DqPlanInvoice[], existing: DqExistingIssue[]): DqPlan {
  const expected = new Map<string, { invoiceId: string; code: DqIssueCode; detail: string }>();
  const amountDecByCode: Record<DqIssueCode, Prisma.Decimal> = {
    PENDING_INVOICE_NO: new Prisma.Decimal(0),
    NO_INVOICE_REQUIRED: new Prisma.Decimal(0),
    INVALID_AGING_DATE: new Prisma.Decimal(0),
    DUPLICATE_INVOICE_NO: new Prisma.Decimal(0),
  };
  const byCode: Record<DqIssueCode, { count: number; amount: number }> = {
    PENDING_INVOICE_NO: { count: 0, amount: 0 },
    NO_INVOICE_REQUIRED: { count: 0, amount: 0 },
    INVALID_AGING_DATE: { count: 0, amount: 0 },
    DUPLICATE_INVOICE_NO: { count: 0, amount: 0 },
  };
  for (const inv of invoices) {
    for (const item of classifyInvoiceDqIssues(inv)) {
      const key = `${inv.id}::${item.code}`;
      expected.set(key, { invoiceId: inv.id, code: item.code, detail: item.detail });
      byCode[item.code].count += 1;
      amountDecByCode[item.code] = amountDecByCode[item.code].plus(inv.amount.toString());
    }
  }
  for (const code of DQ_ISSUE_CODES) {
    byCode[code].amount = amountDecByCode[code].toDecimalPlaces(2).toNumber();
  }

  const seenKeys = new Set<string>();
  const toCreate: DqPlan["toCreate"] = [];
  const reopenItems: DqPlan["reopenItems"] = [];
  const toResolveIds: string[] = [];
  const toUpdate: DqPlan["toUpdate"] = [];
  let unchangedCount = 0;

  for (const e of existing) {
    if (!(DQ_ISSUE_CODES as readonly string[]).includes(e.issueCode)) continue;
    const key = `${e.invoiceId}::${e.issueCode}`;
    const exp = expected.get(key);
    if (exp) {
      seenKeys.add(key);
      if (e.status === "RESOLVED") {
        reopenItems.push({ id: e.id, detail: exp.detail });
      } else if (e.detail !== exp.detail || e.resolvedAt != null) {
        toUpdate.push({ id: e.id, detail: exp.detail });
      } else {
        unchangedCount += 1;
      }
    } else if (e.status === "OPEN") {
      toResolveIds.push(e.id);
    }
  }

  for (const [key, exp] of expected) {
    if (!seenKeys.has(key)) {
      toCreate.push({ invoiceId: exp.invoiceId, issueCode: exp.code, detail: exp.detail });
    }
  }

  return {
    issueRows: expected.size,
    affectedInvoices: new Set([...expected.values()].map((x) => x.invoiceId)).size,
    byCode,
    toCreate,
    reopenItems,
    reopenIds: reopenItems.map((item) => item.id),
    toResolveIds,
    toUpdate,
    createCount: toCreate.length,
    reopenCount: reopenItems.length,
    autoResolveCount: toResolveIds.length,
    updateCount: toUpdate.length,
    unchangedCount,
  };
}
