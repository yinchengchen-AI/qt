// 客户概览 / 关联合同列表
//
// 历史: 这个文件原本叫 followup.ts, 同时承担"客户跟进"和"客户 360 概览"两件事.
// 2026-06: 跟进 (FollowUp) 功能下线, 跟进相关的 service (addFollowUp / listFollowUps /
// getFollowUpOverview / canSeeAllFollowUps 等) 全部删除, 剩余的 getCustomerOverview 与
// listCustomerContracts 继续服务:
//   - GET /api/customers/[id]/overview
//   - GET /api/customers/[id]/pdf
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { Prisma } from "@prisma/client";
import { INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";

export async function listCustomerContracts(user: SessionUser, customerId: string) {
  requirePermission(user.roleCode, RESOURCE.CUSTOMER, ACTION.READ);
  // 客户存在性校验; 读放开后不再按 owner 过滤, 真不存在才 404
  await prisma.customer.findFirstOrThrow({
    where: { id: customerId, deletedAt: null }
  });
  return prisma.contract.findMany({
    where: { customerId, deletedAt: null },
    orderBy: { signDate: "desc" }
  });
}

export type CustomerOverview = {
  contracts: Array<{
    id: string;
    contractNo: string;
    title: string;
    serviceType: string;
    status: string;
    signDate: string;
    startDate: string;
    endDate: string;
    totalAmount: string;
  }>;
  invoices: Array<{
    id: string;
    invoiceNo: string;
    status: string;
    amount: string;
    actualIssueDate: string | null;
    contractId: string;
    contractNo: string;
  }>;
  payments: Array<{
    id: string;
    paymentNo: string;
    status: string;
    amount: string;
    receiveDate: string;
    contractId: string;
    contractNo: string;
  }>;
  totals: {
    contractCount: number;
    invoiceCount: number;
    paymentCount: number;
    contractTotal: number; // 元
    invoicedTotal: number;
    paidTotal: number;
  };
};

export async function getCustomerOverview(
  user: SessionUser,
  customerId: string
): Promise<CustomerOverview> {
  requirePermission(user.roleCode, RESOURCE.CUSTOMER, ACTION.READ);
  // 客户存在性校验; 读放开后不再按 owner 过滤
  const c = await prisma.customer.findFirst({ where: { id: customerId, deletedAt: null } });
  if (!c) throw new ApiError(ERROR_CODES.NOT_FOUND, "客户不存在", 404);

  // 2. 一次性查所有相关数据
  const contracts = await prisma.contract.findMany({
    where: { customerId, deletedAt: null },
    orderBy: { signDate: "desc" }
  });
  const contractIds = contracts.map((c) => c.id);
  const [invoices, payments] = await Promise.all([
    prisma.invoice.findMany({
      where: { contractId: { in: contractIds }, deletedAt: null },
      orderBy: { applyDate: "desc" }
    }),
    prisma.payment.findMany({
      where: { contractId: { in: contractIds }, deletedAt: null },
      orderBy: { receivedAt: "desc" }
    })
  ]);
  // 合同号 map
  const contractNoMap = new Map(contracts.map((c) => [c.id, c.contractNo]));
  // 汇总口径与合同详情/列表一致（Decimal 累加）：
  //   - contractTotal: 全部未删合同总额（含草稿/完结）；
  //   - invoicedTotal: 仅已开票有效口径（ISSUED + RED_FLUSHED + 红冲负票 ISSUED，红冲对净额相抵），不含草稿/待审/驳回/作废；
  //   - paidTotal: 仅已确认/已对账实收（CONFIRMED/RECONCILED），绝不含 PLANNED/CANCELLED/REFUNDED。
  const contractTotalDec = contracts.reduce((s, ct) => s.plus(ct.totalAmount), new Prisma.Decimal(0));
  const invoicedTotalDec = invoices.reduce(
    (s, inv) => ((INVOICE_ISSUED_AMOUNT_STATUSES as readonly string[]).includes(inv.status) ? s.plus(inv.amount) : s),
    new Prisma.Decimal(0),
  );
  const paidTotalDec = payments.reduce(
    (s, p) => (p.status === "CONFIRMED" || p.status === "RECONCILED" ? s.plus(p.amount) : s),
    new Prisma.Decimal(0),
  );
  const round2 = (d: Prisma.Decimal) => d.toDecimalPlaces(2).toNumber();
  return {
    contracts: contracts.map((c) => ({
      id: c.id,
      contractNo: c.contractNo,
      title: c.title,
      serviceType: c.serviceType,
      status: c.status,
      signDate: c.signDate.toISOString(),
      startDate: c.startDate.toISOString(),
      endDate: c.endDate.toISOString(),
      totalAmount: c.totalAmount.toString()
    })),
    invoices: invoices.map((i) => ({
      id: i.id,
      // 正式号可空: 未开票发票展示申请单号
      invoiceNo: i.invoiceNo ?? i.applicationNo,
      status: i.status,
      amount: i.amount.toString(),
      actualIssueDate: i.actualIssueDate ? i.actualIssueDate.toISOString() : null,
      contractId: i.contractId,
      contractNo: contractNoMap.get(i.contractId) ?? ""
    })),
    payments: payments.map((p) => ({
      id: p.id,
      paymentNo: p.paymentNo,
      status: p.status,
      amount: p.amount.toString(),
      receiveDate: p.receivedAt.toISOString(),
      contractId: p.contractId,
      contractNo: contractNoMap.get(p.contractId) ?? ""
    })),
    totals: {
      contractCount: contracts.length,
      invoiceCount: invoices.length,
      paymentCount: payments.length,
      contractTotal: round2(contractTotalDec),
      invoicedTotal: round2(invoicedTotalDec),
      paidTotal: round2(paidTotalDec)
    }
  };
}
