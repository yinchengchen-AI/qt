import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { getAnnualDimensions } from "@/server/services/statistics/annual-dimensions";
import {
  getAnnualContractDetails,
  getAnnualInvoiceDetails,
  getAnnualPaymentDetails
} from "@/server/services/statistics/annual-summary-details";
import { ROLE_PERMISSIONS, setRuntimePermissions, _resetRuntimePermissionsForTests } from "@/lib/shared/permissions";

const TAG = `TEST-ANNUAL-DIM-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const YEAR = new Date().getFullYear();
let dbReachable = false;
let admin: SessionUser | null = null;
let sales: SessionUser | null = null;
let salesId = "";
let disabledOwnerId = "";
let customerId = "";
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    return;
  }
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (!adminRow) return;
  admin = { ...adminRow, roleCode: "ADMIN", permissions: [] };
  const salesRow = await prisma.user.create({
    data: {
      employeeNo: `${TAG}-S`,
      name: `${TAG}-销售`,
      email: `${TAG}@example.com`,
      passwordHash: "not-valid",
      role: { connect: { code: "SALES" } }
    },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  salesId = salesRow.id;
  sales = { ...salesRow, roleCode: "SALES", permissions: [] };
  const disabledOwner = await prisma.user.create({
    data: {
      employeeNo: `${TAG}-D`,
      name: `${TAG}-停用负责人`,
      email: `${TAG}-disabled@example.com`,
      passwordHash: "not-valid",
      status: "DISABLED",
      role: { connect: { code: "SALES" } }
    },
    select: { id: true }
  });
  disabledOwnerId = disabledOwner.id;

  const customer = await prisma.customer.create({
    data: {
      code: TAG,
      name: `${TAG}-客户由管理员负责`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      district: "余杭区",
      town: "仓前街道",
      contactPhone: "13800000000",
      ownerUserId: adminRow.id,
      createdById: adminRow.id,
      updatedById: adminRow.id
    }
  });
  customerId = customer.id;

  const makeContract = async (suffix: string, ownerUserId: string, signerId: string, amount: number, serviceType: string) => {
    const row = await prisma.contract.create({
      data: {
        contractNo: `${TAG}-${suffix}`,
        customerId,
        customerName: `${TAG}-客户由管理员负责`,
        title: `${TAG}-${suffix}`,
        serviceType,
        signDate: new Date(YEAR, 5, 15),
        startDate: new Date(YEAR, 5, 15),
        endDate: new Date(YEAR + 1, 5, 15),
        totalAmount: amount,
        taxRate: 0.06,
        taxAmount: amount * 0.06 / 1.06,
        amountExcludingTax: amount / 1.06,
        paymentMethod: "LUMP_SUM",
        attachments: [],
        status: "ACTIVE",
        ownerUserId,
        signerId,
        createdById: ownerUserId,
        updatedById: ownerUserId
      }
    });
    contractIds.push(row.id);
    return row;
  };
  const salesContract = await makeContract("SALES-OWNER", salesRow.id, adminRow.id, 1000, "SAFETY_CONSULT");
  const adminContract = await makeContract("ADMIN-OWNER", adminRow.id, salesRow.id, 2000, "EVALUATION");
  const disabledContract = await makeContract("DISABLED-OWNER", disabledOwner.id, salesRow.id, 500, "OTHER");

  const makeInvoice = async (contractId: string, ownerId: string, amount: number, status = "ISSUED", suffix = "") => {
    const row = await prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-INV-${contractId}${suffix}`,
        contractId,
        customerId,
        customerName: `${TAG}-客户由管理员负责`,
        invoiceType: "VAT_SPECIAL",
        amount,
        taxRate: 0.06,
        taxAmount: amount * 0.06 / 1.06,
        amountExcludingTax: amount / 1.06,
        applyDate: new Date(YEAR, 5, 16),
        actualIssueDate: new Date(YEAR, 5, 16),
        titleType: "COMPANY",
        titleName: `${TAG}-抬头`,
        status,
        applicantUserId: ownerId,
        attachments: [],
        createdById: ownerId,
        updatedById: ownerId
      }
    });
    invoiceIds.push(row.id);
  };
  await makeInvoice(salesContract.id, salesRow.id, 600);
  await makeInvoice(adminContract.id, adminRow.id, 400);
  await makeInvoice(disabledContract.id, disabledOwner.id, 100);
  await makeInvoice(salesContract.id, salesRow.id, 100, "RED_FLUSHED", "-RED-ORIGINAL");
  await makeInvoice(salesContract.id, salesRow.id, -100, "ISSUED", "-RED-NEGATIVE");

  const makePayment = async (contractId: string, ownerId: string, amount: number) => {
    const row = await prisma.payment.create({
      data: {
        paymentNo: `${TAG}-PAY-${contractId}`,
        customerId,
        contractId,
        amount,
        receivedAt: new Date(YEAR, 5, 17),
        method: "BANK_TRANSFER",
        status: "CONFIRMED",
        recorderUserId: ownerId,
        createdById: ownerId,
        updatedById: ownerId
      }
    });
    paymentIds.push(row.id);
  };
  await makePayment(salesContract.id, salesRow.id, 300);
  await makePayment(adminContract.id, adminRow.id, 200);
  await makePayment(disabledContract.id, disabledOwner.id, 50);
});

afterAll(async () => {
  _resetRuntimePermissionsForTests();
  if (!dbReachable) return;
  await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
  await prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } });
  await prisma.contract.deleteMany({ where: { id: { in: contractIds } } });
  if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
  if (salesId) await prisma.user.deleteMany({ where: { id: salesId } });
  if (disabledOwnerId) await prisma.user.deleteMany({ where: { id: disabledOwnerId } });
});

describe("getAnnualDimensions strict-owner", () => {
  const range = { from: new Date(YEAR, 0, 1), to: new Date(YEAR, 11, 31, 23, 59, 59, 999) };

  it("管理员得到完整团队，且 ADMIN 历史业绩不丢失", async (ctx) => {
    if (!dbReachable || !admin) return ctx.skip();
    const result = await getAnnualDimensions(admin, range);
    const salesRow = result.team.find((row) => row.key === sales?.id);
    const adminRow = result.team.find((row) => row.key === admin?.id);

    expect(salesRow).toMatchObject({ contractAmount: 1000, invoiceAmount: 600, paymentAmount: 300 });
    expect(adminRow?.contractAmount).toBeGreaterThanOrEqual(2000);
    expect(adminRow?.invoiceAmount).toBeGreaterThanOrEqual(400);
    expect(adminRow?.paymentAmount).toBeGreaterThanOrEqual(200);
    const disabledRow = result.team.find((row) => row.key === disabledOwnerId);
    expect(disabledRow).toMatchObject({
      name: `${TAG}-停用负责人`,
      contractAmount: 500,
      invoiceAmount: 100,
      paymentAmount: 50
    });
    expect(result.team.reduce((sum, row) => sum + row.contractAmount, 0)).toBeGreaterThanOrEqual(3000);
    expect(result.serviceTypes.find((row) => row.key === "SAFETY_CONSULT")?.contractAmount).toBeGreaterThanOrEqual(1000);
  });

  it("销售只按合同 owner 看自己，即使作为他人合同签约人也不混入", async (ctx) => {
    if (!dbReachable || !sales) return ctx.skip();
    const result = await getAnnualDimensions(sales, range);

    expect(result.team).toHaveLength(1);
    expect(result.team[0]).toMatchObject({ key: sales.id, contractAmount: 1000, invoiceAmount: 600, paymentAmount: 300 });
    expect(result.customers).toHaveLength(1);
    expect(result.customers[0]?.contractAmount).toBe(1000);
    expect(result.regions.reduce((sum, row) => sum + row.contractAmount, 0)).toBe(1000);
    expect(result.serviceTypes).toEqual([
      { key: "SAFETY_CONSULT", contractCount: 1, contractAmount: 1000 }
    ]);
  });

  it("客户与区域由合同 owner 的结果集反查，不受客户 owner 限制", async (ctx) => {
    if (!dbReachable || !sales) return ctx.skip();
    const result = await getAnnualDimensions(sales, range);

    expect(result.customers[0]?.name).toContain("客户由管理员负责");
    expect(result.regions[0]).toMatchObject({ district: "余杭区", town: "仓前街道", customerCount: 1 });
    expect(result.activeCustomerCount).toBe(1);
  });
});

describe("年度三类明细", () => {
  const range = { from: new Date(YEAR, 0, 1), to: new Date(YEAR, 11, 31, 23, 59, 59, 999) };

  it("动态授予 EXPORT 后，销售仍只能导出 strict-owner 明细，红冲净额与预收款可对账", async (ctx) => {
    if (!dbReachable || !sales) return ctx.skip();
    setRuntimePermissions("SALES", ROLE_PERMISSIONS.SALES.map((permission) =>
      permission.resource === "STATISTICS"
        ? { ...permission, actions: [...permission.actions, "EXPORT"] }
        : permission
    ));
    try {
      const [contracts, invoices, payments, truncatedInvoices] = await Promise.all([
        getAnnualContractDetails(sales, range, 100),
        getAnnualInvoiceDetails(sales, range, 100),
        getAnnualPaymentDetails(sales, range, 100),
        getAnnualInvoiceDetails(sales, range, 1)
      ]);

      expect(contracts.totalAmount).toBe(1000);
      expect(contracts.rows).toHaveLength(1);
      expect(contracts.rows[0]?.ownerName).toBe(sales.name);
      expect(invoices.totalAmount).toBe(600);
      expect(invoices.rows.map((row) => row.status)).toEqual(expect.arrayContaining(["ISSUED", "RED_FLUSHED"]));
      expect(invoices.rows.some((row) => row.amount === -100)).toBe(true);
      expect(truncatedInvoices).toMatchObject({ totalCount: 3, totalAmount: 600, truncated: true });
      expect(truncatedInvoices.rows).toHaveLength(1);
      expect(payments.totalAmount).toBe(300);
      expect(payments.rows).toHaveLength(1);
      expect(payments.rows[0]?.invoiceId).toBeNull();

      const expert: SessionUser = { ...sales, roleCode: "EXPERT" };
      setRuntimePermissions("EXPERT", ROLE_PERMISSIONS.EXPERT.map((permission) =>
        permission.resource === "STATISTICS"
          ? { ...permission, actions: [...permission.actions, "EXPORT"] }
          : permission
      ));
      const [expertDimensions, expertContracts] = await Promise.all([
        getAnnualDimensions(expert, range),
        getAnnualContractDetails(expert, range, 100)
      ]);
      expect(expertDimensions.team).toHaveLength(1);
      expect(expertDimensions.team[0]).toMatchObject({ key: expert.id, contractAmount: 1000 });
      expect(expertContracts.totalAmount).toBe(1000);
      expect(expertContracts.rows.every((row) => row.ownerName === expert.name)).toBe(true);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });
});
