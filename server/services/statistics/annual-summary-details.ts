import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { DateRange } from "@/lib/shared/date-range";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { ownerEq, ownerViaContract } from "@/server/auth/ownership";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

export type AnnualDetailResult<T> = {
  rows: T[];
  totalCount: number;
  totalAmount: number;
  truncated: boolean;
};

export type AnnualContractDetail = {
  id: string;
  contractNo: string;
  customerName: string;
  serviceType: string;
  ownerName: string;
  signerName: string;
  signDate: string;
  amount: number;
};

export type AnnualInvoiceDetail = {
  id: string;
  invoiceNo: string;
  customerName: string;
  contractNo: string;
  ownerName: string;
  status: string;
  actualIssueDate: string;
  amount: number;
};

export type AnnualPaymentDetail = {
  id: string;
  paymentNo: string;
  customerName: string;
  contractNo: string;
  invoiceId: string | null;
  invoiceNo: string | null;
  ownerName: string;
  status: string;
  receivedAt: string;
  amount: number;
};

function dateFilter(range: DateRange): { gte?: Date; lte?: Date } {
  return {
    ...(range.from ? { gte: range.from } : {}),
    ...(range.to ? { lte: range.to } : {})
  };
}

function limit(value: number): number {
  return Math.max(1, Math.floor(value));
}

function amount(value: unknown): number {
  return Number(Number(value ?? 0).toFixed(2));
}

export async function getAnnualContractDetails(
  user: SessionUser,
  range: DateRange,
  maxRows: number
): Promise<AnnualDetailResult<AnnualContractDetail>> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.EXPORT);
  const where: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    signDate: dateFilter(range),
    ...ownerEq(user)
  };
  const [aggregate, rows] = await Promise.all([
    prisma.contract.aggregate({ where, _count: { _all: true }, _sum: { totalAmount: true } }),
    prisma.contract.findMany({
      where,
      select: {
        id: true,
        contractNo: true,
        customerName: true,
        serviceType: true,
        signDate: true,
        totalAmount: true,
        owner: { select: { name: true } },
        signer: { select: { name: true } }
      },
      orderBy: [{ signDate: "asc" }, { contractNo: "asc" }],
      take: limit(maxRows)
    })
  ]);
  return {
    rows: rows.map((row) => ({
      id: row.id,
      contractNo: row.contractNo,
      customerName: row.customerName,
      serviceType: row.serviceType,
      ownerName: row.owner?.name ?? "未知负责人",
      signerName: row.signer?.name ?? "未知签约人",
      signDate: row.signDate.toISOString(),
      amount: amount(row.totalAmount)
    })),
    totalCount: aggregate._count._all,
    totalAmount: amount(aggregate._sum.totalAmount),
    truncated: aggregate._count._all > rows.length
  };
}

export async function getAnnualInvoiceDetails(
  user: SessionUser,
  range: DateRange,
  maxRows: number
): Promise<AnnualDetailResult<AnnualInvoiceDetail>> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.EXPORT);
  const where: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    actualIssueDate: dateFilter(range),
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
  const [aggregate, rows] = await Promise.all([
    prisma.invoice.aggregate({ where, _count: { _all: true }, _sum: { amount: true } }),
    prisma.invoice.findMany({
      where,
      select: {
        id: true,
        invoiceNo: true,
        applicationNo: true,
        customerName: true,
        status: true,
        actualIssueDate: true,
        amount: true,
        contract: { select: { contractNo: true, owner: { select: { name: true } } } }
      },
      orderBy: [{ actualIssueDate: "asc" }, { invoiceNo: "asc" }],
      take: limit(maxRows)
    })
  ]);
  return {
    rows: rows.map((row) => ({
      id: row.id,
      invoiceNo: row.invoiceNo ?? row.applicationNo,
      customerName: row.customerName,
      contractNo: row.contract.contractNo,
      ownerName: row.contract.owner?.name ?? "未知负责人",
      status: row.status,
      actualIssueDate: row.actualIssueDate?.toISOString() ?? "",
      amount: amount(row.amount)
    })),
    totalCount: aggregate._count._all,
    totalAmount: amount(aggregate._sum.amount),
    truncated: aggregate._count._all > rows.length
  };
}

export async function getAnnualPaymentDetails(
  user: SessionUser,
  range: DateRange,
  maxRows: number
): Promise<AnnualDetailResult<AnnualPaymentDetail>> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.EXPORT);
  const where: Prisma.PaymentWhereInput = {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    receivedAt: dateFilter(range),
    ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
  };
  const [aggregate, rows] = await Promise.all([
    prisma.payment.aggregate({ where, _count: { _all: true }, _sum: { amount: true } }),
    prisma.payment.findMany({
      where,
      select: {
        id: true,
        paymentNo: true,
        invoiceId: true,
        status: true,
        receivedAt: true,
        amount: true,
        customer: { select: { name: true } },
        contract: { select: { contractNo: true, customerName: true, owner: { select: { name: true } } } },
        invoice: { select: { invoiceNo: true } }
      },
      orderBy: [{ receivedAt: "asc" }, { paymentNo: "asc" }],
      take: limit(maxRows)
    })
  ]);
  return {
    rows: rows.map((row) => ({
      id: row.id,
      paymentNo: row.paymentNo,
      customerName: row.customer?.name ?? row.contract.customerName,
      contractNo: row.contract.contractNo,
      invoiceId: row.invoiceId,
      invoiceNo: row.invoice?.invoiceNo ?? null,
      ownerName: row.contract.owner?.name ?? "未知负责人",
      status: row.status,
      receivedAt: row.receivedAt.toISOString(),
      amount: amount(row.amount)
    })),
    totalCount: aggregate._count._all,
    totalAmount: amount(aggregate._sum.amount),
    truncated: aggregate._count._all > rows.length
  };
}
