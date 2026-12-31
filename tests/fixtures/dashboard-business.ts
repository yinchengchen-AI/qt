import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";

type RoleCode = SessionUser["roleCode"];

export function makeTestUser(row: { id: string; employeeNo: string; name: string; email: string | null }, roleCode: RoleCode): SessionUser {
  return { id: row.id, employeeNo: row.employeeNo, name: row.name, email: row.email ?? "", roleCode, permissions: [] };
}

/**
 * 真实 PG 测试夹具：直接 Prisma 写入（不触发 service 审计/通知副作用），
 * 追踪全部主键并在 cleanup 中按 FK 逆序彻底清理（含自引用 renewedFromId 与 DQ 问题行）。
 */
export async function createDashboardWorld(anchorNow: Date, prefix = "TDW") {
  const tag = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const userIds: string[] = [];
  const customerIds: string[] = [];
  const contractIds: string[] = [];
  const invoiceIds: string[] = [];
  const paymentIds: string[] = [];
  let seq = 0;
  const nextSeq = () => ++seq;

  async function addUser(roleCode: RoleCode, label: string): Promise<SessionUser> {
    const n = nextSeq();
    const u = await prisma.user.create({
      data: {
        employeeNo: `${tag}-${label}-${n}`,
        name: `${tag}-${label}`,
        email: `${tag}-${n}@example.com`,
        passwordHash: "not-valid",
        isSystem: true,
        role: { connect: { code: roleCode } }
      },
      select: { id: true, employeeNo: true, name: true, email: true }
    });
    userIds.push(u.id);
    return makeTestUser(u, roleCode);
  }

  async function addCustomer(ownerUserId: string, label: string, opts?: { createdAt?: Date; town?: string | null; district?: string | null }) {
    const n = nextSeq();
    const c = await prisma.customer.create({
      data: {
        code: `${tag}-C${n}`,
        name: `${tag}-${label}`,
        customerType: "ENTERPRISE",
        province: "浙江省",
        city: "杭州市",
        district: opts?.district ?? "余杭区",
        town: opts?.town ?? null,
        contactPhone: "13800000000",
        ownerUserId,
        createdById: ownerUserId,
        updatedById: ownerUserId,
        createdAt: opts?.createdAt ?? anchorNow
      }
    });
    customerIds.push(c.id);
    return c;
  }

  async function addContract(opts: {
    customer: { id: string; name: string };
    ownerUserId: string;
    label: string;
    amount: number;
    signDate: Date;
    startDate?: Date;
    endDate?: Date;
    status?: string;
    isLegacy?: boolean;
    renewedFromId?: string | null;
  }) {
    const n = nextSeq();
    const amount = new Prisma.Decimal(opts.amount);
    const tax = amount.mul("0.06").div("1.06").toDecimalPlaces(2);
    const c = await prisma.contract.create({
      data: {
        contractNo: `${tag}-HT-${n}`,
        customerId: opts.customer.id,
        customerName: opts.customer.name,
        title: `${tag}-合同-${opts.label}`,
        serviceType: "OTHER",
        signDate: opts.signDate,
        startDate: opts.startDate ?? opts.signDate,
        endDate: opts.endDate ?? new Date(opts.signDate.getTime() + 365 * 86_400_000),
        totalAmount: amount,
        taxRate: new Prisma.Decimal("0.06"),
        taxAmount: tax,
        amountExcludingTax: amount.minus(tax),
        paymentMethod: "LUMP_SUM",
        installmentPlan: [],
        status: opts.status ?? "ACTIVE",
        isLegacyZeroAmount: opts.isLegacy ?? false,
        renewedFromId: opts.renewedFromId ?? null,
        ownerUserId: opts.ownerUserId,
        signerId: opts.ownerUserId,
        attachments: [],
        createdById: opts.ownerUserId,
        updatedById: opts.ownerUserId
      }
    });
    contractIds.push(c.id);
    return c;
  }

  async function addInvoice(opts: {
    contract: { id: string; customerId: string; customerName: string };
    actorId: string;
    label: string;
    amount: number;
    status?: string;
    actualIssueDate?: Date | null;
    dueDate?: Date | null;
    dqCode?: string;
  }) {
    const n = nextSeq();
    const amount = new Prisma.Decimal(opts.amount);
    const abs = amount.abs();
    const taxAbs = abs.mul("0.06").div("1.06").toDecimalPlaces(2);
    const tax = amount.isNegative() ? taxAbs.negated() : taxAbs;
    const inv = await prisma.invoice.create({
      data: {
        invoiceNo: `${tag}-INV-${n}`,
        contractId: opts.contract.id,
        customerId: opts.contract.customerId,
        customerName: opts.contract.customerName,
        invoiceType: "VAT_SPECIAL",
        amount,
        taxRate: new Prisma.Decimal("0.06"),
        taxAmount: tax,
        amountExcludingTax: amount.minus(tax),
        applyDate: opts.actualIssueDate ?? anchorNow,
        actualIssueDate: opts.actualIssueDate === undefined ? anchorNow : opts.actualIssueDate,
        dueDate: opts.dueDate === undefined ? anchorNow : opts.dueDate,
        titleType: "COMPANY",
        titleName: `${tag}-抬头`,
        status: opts.status ?? "ISSUED",
        applicantUserId: opts.actorId,
        attachments: [],
        createdById: opts.actorId,
        updatedById: opts.actorId
      }
    });
    invoiceIds.push(inv.id);
    if (opts.dqCode) {
      await prisma.invoiceDataQualityIssue.create({
        data: { invoiceId: inv.id, issueCode: opts.dqCode, status: "OPEN" }
      });
    }
    return inv;
  }

  async function addPayment(opts: {
    contract: { id: string; customerId: string };
    actorId: string;
    label: string;
    amount: number;
    status?: string;
    receivedAt: Date;
    invoiceId?: string | null;
  }) {
    const n = nextSeq();
    const p = await prisma.payment.create({
      data: {
        paymentNo: `${tag}-PAY-${n}`,
        customerId: opts.contract.customerId,
        contractId: opts.contract.id,
        invoiceId: opts.invoiceId ?? null,
        amount: new Prisma.Decimal(opts.amount),
        receivedAt: opts.receivedAt,
        method: "BANK_TRANSFER",
        status: opts.status ?? "CONFIRMED",
        recorderUserId: opts.actorId,
        createdById: opts.actorId,
        updatedById: opts.actorId
      }
    });
    paymentIds.push(p.id);
    return p;
  }

  async function cleanup() {
    if (paymentIds.length > 0) {
      await prisma.payment.deleteMany({ where: { OR: [{ id: { in: paymentIds } }, { contractId: { in: contractIds } }] } });
    }
    if (invoiceIds.length > 0) {
      await prisma.invoiceDataQualityIssue.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
      await prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds } } });
      await prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
    }
    if (contractIds.length > 0) {
      await prisma.contract.updateMany({ where: { id: { in: contractIds } }, data: { renewedFromId: null } });
      await prisma.contract.deleteMany({ where: { id: { in: contractIds } } });
    }
    if (customerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    }
    if (userIds.length > 0) {
      await prisma.message.deleteMany({ where: { receiverUserId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
  }

  return { tag, anchorNow, addUser, addCustomer, addContract, addInvoice, addPayment, cleanup };
}
