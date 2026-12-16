import { requirePermission } from "@/server/auth/permissions";
import {
  Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { DateRange } from "@/lib/shared/date-range";
import { ownerEq,
  ownerViaContract } from "@/server/auth/ownership";
import { ACTION,
  RESOURCE
} from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import type {
  AnnualCustomerRow,
  AnnualOwnerRow,
  AnnualRegionRow,
  AnnualServiceTypeRow
} from "@/lib/types/annual-summary";

export type AnnualDimensions = {
  team: AnnualOwnerRow[];
  customers: AnnualCustomerRow[];
  regions: AnnualRegionRow[];
  serviceTypes: Array<Omit<AnnualServiceTypeRow, "label">>;
  activeCustomerCount: number;
};

type Accumulator = {
  contractCount: number;
  contractAmount: Prisma.Decimal;
  invoiceAmount: Prisma.Decimal;
  paymentAmount: Prisma.Decimal;
};

const zero = () => ({
  contractCount: 0,
  contractAmount: new Prisma.Decimal(0),
  invoiceAmount: new Prisma.Decimal(0),
  paymentAmount: new Prisma.Decimal(0)
});

function accumulator(map: Map<string, Accumulator>, key: string): Accumulator {
  const current = map.get(key) ?? zero();
  map.set(key, current);
  return current;
}

function rounded(value: Prisma.Decimal): number {
  return value.toDecimalPlaces(2).toNumber();
}

function metrics(row: Accumulator) {
  return {
    contractCount: row.contractCount,
    contractAmount: rounded(row.contractAmount),
    invoiceAmount: rounded(row.invoiceAmount),
    paymentAmount: rounded(row.paymentAmount)
  };
}

export async function getAnnualDimensions(user: SessionUser, range: DateRange): Promise<AnnualDimensions> {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const signDate = {
    ...(range.from ? { gte: range.from } : {}),
    ...(range.to ? { lte: range.to } : {})
  };
  const issueDate = {
    ...(range.from ? { gte: range.from } : {}),
    ...(range.to ? { lte: range.to } : {})
  };
  const receivedAt = {
    ...(range.from ? { gte: range.from } : {}),
    ...(range.to ? { lte: range.to } : {})
  };
  const contractWhere: Prisma.ContractWhereInput = {
    deletedAt: null,
    status: { in: ["ACTIVE", "CLOSED"] },
    isLegacyZeroAmount: false,
    signDate,
    ...ownerEq(user)
  };
  const invoiceWhere: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] },
    actualIssueDate: issueDate,
    ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
  };
  const paymentWhere: Prisma.PaymentWhereInput = {
    deletedAt: null,
    status: { in: ["CONFIRMED", "RECONCILED"] },
    receivedAt,
    ...(ownerViaContract(user) as Prisma.PaymentWhereInput)
  };

  const [
    contractByOwner,
    contractByCustomer,
    contractByService,
    invoiceByOwnerContract,
    paymentByOwnerContract,
    invoiceByCustomer,
    paymentByCustomer
  ] = await Promise.all([
    prisma.contract.groupBy({
      by: ["ownerUserId"],
      where: contractWhere,
      _count: { _all: true },
      _sum: { totalAmount: true }
    }),
    prisma.contract.groupBy({
      by: ["customerId"],
      where: contractWhere,
      _count: { _all: true },
      _sum: { totalAmount: true }
    }),
    prisma.contract.groupBy({
      by: ["serviceType"],
      where: contractWhere,
      _count: { _all: true },
      _sum: { totalAmount: true }
    }),
    prisma.invoice.groupBy({
      by: ["contractId"],
      where: invoiceWhere,
      _sum: { amount: true }
    }),
    prisma.payment.groupBy({
      by: ["contractId"],
      where: paymentWhere,
      _sum: { amount: true }
    }),
    prisma.invoice.groupBy({
      by: ["customerId"],
      where: invoiceWhere,
      _sum: { amount: true }
    }),
    prisma.payment.groupBy({
      by: ["customerId"],
      where: paymentWhere,
      _sum: { amount: true }
    })
  ]);

  const ownerContractIds = [...new Set([
    ...invoiceByOwnerContract.map((row) => row.contractId),
    ...paymentByOwnerContract.map((row) => row.contractId)
  ])];
  const customerIds = [...new Set([
    ...contractByCustomer.map((row) => row.customerId),
    ...invoiceByCustomer.map((row) => row.customerId),
    ...paymentByCustomer.map((row) => row.customerId)
  ])];
  const ownerContracts = ownerContractIds.length > 0
    ? await prisma.contract.findMany({
        where: { id: { in: ownerContractIds } },
        select: { id: true, ownerUserId: true }
      })
    : [];
  const ownerByContract = new Map(ownerContracts.map((row) => [row.id, row.ownerUserId]));
  const ownerIds = [...new Set([
    ...contractByOwner.map((row) => row.ownerUserId),
    ...ownerContracts.map((row) => row.ownerUserId)
  ])];
  const [owners, customers] = await Promise.all([
    ownerIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: ownerIds } },
          select: { id: true, name: true, employeeNo: true }
        })
      : [],
    customerIds.length > 0
      ? prisma.customer.findMany({
          where: { id: { in: customerIds } },
          select: { id: true, name: true, code: true, district: true, town: true }
        })
      : []
  ]);
  const ownerMap = new Map(owners.map((row) => [row.id, row]));
  const customerMap = new Map(customers.map((row) => [row.id, row]));

  const byOwner = new Map<string, Accumulator>();
  for (const row of contractByOwner) {
    const target = accumulator(byOwner, row.ownerUserId);
    target.contractCount = row._count._all;
    target.contractAmount = target.contractAmount.plus(row._sum.totalAmount ?? 0);
  }
  for (const row of invoiceByOwnerContract) {
    const ownerId = ownerByContract.get(row.contractId);
    if (!ownerId) continue;
    accumulator(byOwner, ownerId).invoiceAmount = accumulator(byOwner, ownerId).invoiceAmount.plus(row._sum.amount ?? 0);
  }
  for (const row of paymentByOwnerContract) {
    const ownerId = ownerByContract.get(row.contractId);
    if (!ownerId) continue;
    accumulator(byOwner, ownerId).paymentAmount = accumulator(byOwner, ownerId).paymentAmount.plus(row._sum.amount ?? 0);
  }
  const team = [...byOwner.entries()].map(([key, row]) => {
    const owner = ownerMap.get(key);
    return {
      key,
      name: owner?.name ?? "未知负责人",
      employeeNo: owner?.employeeNo ?? null,
      ...metrics(row)
    };
  }).sort((a, b) => b.contractAmount - a.contractAmount || a.name.localeCompare(b.name, "zh-CN"));

  const byCustomer = new Map<string, Accumulator>();
  for (const row of contractByCustomer) {
    const target = accumulator(byCustomer, row.customerId);
    target.contractCount = row._count._all;
    target.contractAmount = target.contractAmount.plus(row._sum.totalAmount ?? 0);
  }
  for (const row of invoiceByCustomer) {
    accumulator(byCustomer, row.customerId).invoiceAmount = accumulator(byCustomer, row.customerId).invoiceAmount.plus(row._sum.amount ?? 0);
  }
  for (const row of paymentByCustomer) {
    accumulator(byCustomer, row.customerId).paymentAmount = accumulator(byCustomer, row.customerId).paymentAmount.plus(row._sum.amount ?? 0);
  }
  const customerRows = [...byCustomer.entries()].map(([key, row]) => {
    const customer = customerMap.get(key);
    return {
      key,
      name: customer?.name ?? "客户资料缺失",
      code: customer?.code ?? null,
      ...metrics(row)
    } satisfies AnnualCustomerRow;
  }).sort((a, b) => b.contractAmount - a.contractAmount || a.name.localeCompare(b.name, "zh-CN"));

  const regionMap = new Map<string, AnnualRegionRow>();
  for (const row of customerRows) {
    const customer = customerMap.get(row.key);
    const district = customer?.district ?? null;
    const town = customer?.town ?? null;
    const name = district && town ? `${district} ${town}`
      : town ? town
      : district ? `${district} (未填镇街)`
      : "未填写";
    const key = `${district ?? ""}:${town ?? ""}`;
    const region = regionMap.get(key) ?? {
      key,
      name,
      district,
      town,
      customerCount: 0,
      contractCount: 0,
      contractAmount: 0,
      invoiceAmount: 0,
      paymentAmount: 0
    };
    region.customerCount += 1;
    region.contractCount += row.contractCount;
    region.contractAmount = Number((region.contractAmount + row.contractAmount).toFixed(2));
    region.invoiceAmount = Number((region.invoiceAmount + row.invoiceAmount).toFixed(2));
    region.paymentAmount = Number((region.paymentAmount + row.paymentAmount).toFixed(2));
    regionMap.set(key, region);
  }

  return {
    team,
    customers: customerRows,
    regions: [...regionMap.values()].sort((a, b) => b.contractAmount - a.contractAmount || a.name.localeCompare(b.name, "zh-CN")),
    serviceTypes: contractByService.map((row) => ({
      key: row.serviceType,
      contractCount: row._count._all,
      contractAmount: rounded(new Prisma.Decimal(row._sum.totalAmount ?? 0))
    })).sort((a, b) => b.contractAmount - a.contractAmount),
    activeCustomerCount: customerRows.filter((row) => row.contractCount > 0).length
  };
}
