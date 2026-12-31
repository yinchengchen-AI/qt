import type { Prisma } from "@prisma/client";
import type { SessionUser } from "@/lib/types/session";
import { isRowRestricted, ownerEq, ownerViaContract } from "@/server/auth/ownership";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import type { DashboardScope } from "@/lib/types/dashboard";

export type ResolvedInstantRange = { from: Date; to: Date };

export function getStatsScopeMeta(user: SessionUser): { scope: DashboardScope; scopeLabel: string; rowRestricted: boolean } {
  const rowRestricted = isRowRestricted(user);
  return {
    scope: rowRestricted ? "PERSONAL" : "COMPANY",
    scopeLabel: rowRestricted ? `${user.name}（${user.employeeNo}）的负责范围` : "全公司统计范围",
    rowRestricted
  };
}

export function contractSignWhere(user: SessionUser, range: ResolvedInstantRange): Prisma.ContractWhereInput {
  return {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    signDate: { gte: range.from, lte: range.to },
    ...ownerEq(user)
  } as Prisma.ContractWhereInput;
}

export function invoiceIssuedWhere(user: SessionUser, range: ResolvedInstantRange): Prisma.InvoiceWhereInput {
  return {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    actualIssueDate: { gte: range.from, lte: range.to },
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
}

export function paymentReceivedWhere(user: SessionUser, range: ResolvedInstantRange): Prisma.PaymentWhereInput {
  return {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    receivedAt: { gte: range.from, lte: range.to },
    ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
  };
}

export function pendingReviewInvoiceWhere(user: SessionUser): Prisma.InvoiceWhereInput {
  return {
    deletedAt: null,
    status: "PENDING_FINANCE",
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
}

export function activeContractScopeWhere(user: SessionUser): Prisma.ContractWhereInput {
  return {
    deletedAt: null,
    status: "ACTIVE",
    isLegacyZeroAmount: false,
    ...ownerEq(user)
  } as Prisma.ContractWhereInput;
}

/** 区域名归一化（空白/纯空格视为未填 null），保证区域分组与 Prisma 筛选严格一一对应。 */
export function normalizeRegionPart(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t ? t : null;
}

function regionPartClause(field: "district" | "town", normalized: string | null): Prisma.CustomerWhereInput {
  if (normalized !== null) return { [field]: { equals: normalized } } as Prisma.CustomerWhereInput;
  return { OR: [{ [field]: { equals: null } }, { [field]: { equals: "" } }] } as Prisma.CustomerWhereInput;
}

/** 由前端传入的 district/town（空串代表未填）构造 Customer where，与 normalizeRegionPart 分组完全等价。 */
export function customerRegionFilter(districtRaw: string, townRaw: string): Prisma.CustomerWhereInput {
  const d = normalizeRegionPart(districtRaw);
  const t = normalizeRegionPart(townRaw);
  return { AND: [regionPartClause("district", d), regionPartClause("town", t)] };
}
