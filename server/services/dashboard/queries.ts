import type { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import { isRowRestricted, ownerEq, ownerViaContract } from "@/server/auth/ownership";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import type { DashboardScope } from "@/lib/types/dashboard";

export function getDashboardScopeMeta(user: SessionUser): { scope: DashboardScope; scopeLabel: string; rowRestricted: boolean } {
  const rowRestricted = isRowRestricted(user);
  return {
    scope: rowRestricted ? "PERSONAL" : "COMPANY",
    scopeLabel: rowRestricted ? `${user.name}（${user.employeeNo}）的负责范围` : "全公司统计范围",
    rowRestricted
  };
}

export type ResolvedInstantRange = { from: Date; to: Date };

/** 区间有效新签合同：ACTIVE/CLOSED、非迁移零元占位、按签订日过滤。 */
export function contractSignWhere(user: SessionUser, range: ResolvedInstantRange): Prisma.ContractWhereInput {
  return {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    signDate: { gte: range.from, lte: range.to },
    ...ownerEq(user)
  } as Prisma.ContractWhereInput;
}

/** 区间已开票净额：含 ISSUED 与 RED_FLUSHED（负数红冲票抵减），按实际开票日过滤。 */
export function invoiceIssuedWhere(user: SessionUser, range: ResolvedInstantRange): Prisma.InvoiceWhereInput {
  return {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    actualIssueDate: { gte: range.from, lte: range.to },
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
}

/** 区间实际回款：已确认/已对账，按到账日过滤。 */
export function paymentReceivedWhere(user: SessionUser, range: ResolvedInstantRange): Prisma.PaymentWhereInput {
  return {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    receivedAt: { gte: range.from, lte: range.to },
    ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
  };
}

/** 当前待财务审核发票存量（actualIssueDate 通常为空，不能按开票日过滤）。 */
export function pendingReviewInvoiceWhere(user: SessionUser): Prisma.InvoiceWhereInput {
  return {
    deletedAt: null,
    status: "PENDING_FINANCE",
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
}

/** 生效中非迁移零元占位合同（履约进度与合同行动项共同基数）。 */
export function activeContractScopeWhere(user: SessionUser): Prisma.ContractWhereInput {
  return {
    deletedAt: null,
    status: "ACTIVE",
    isLegacyZeroAmount: false,
    ...ownerEq(user)
  } as Prisma.ContractWhereInput;
}
