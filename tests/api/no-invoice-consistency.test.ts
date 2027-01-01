import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { getUninvoicedContracts } from "@/server/services/statistics";
import { getContractOverview } from "@/server/services/contract/overview";
import { getMyTodos } from "@/server/services/contract/workbench";
import { classifyContractActionCategory } from "@/server/services/dashboard/actions";
import { runDailyLinkageCheck } from "@/server/jobs/daily-linkage-check";
import { ensureConfigFresh, getConfig } from "@/server/services/system/config";
import { businessDayDiff } from "@/lib/shared/business-date";
import type { SessionUser } from "@/lib/types/session";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T9FX3-${Date.now().toString(36).toUpperCase()}`;
const DAY_MS = 86_400_000;
let finance: SessionUser;
let customerId = "";
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const jobMessageIds: string[] = [];

beforeAll(async () => {
  const user = await prisma.user.findFirstOrThrow({
    where: { role: { code: "FINANCE" }, status: "ACTIVE", deletedAt: null, isSystem: false },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  finance = { ...user, email: user.email ?? "", roleCode: "FINANCE", permissions: [] };
  const customer = await prisma.customer.create({
    data: {
      code: `${TAG}-C`, name: `${TAG}-客户`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "05718885500",
      ownerUserId: finance.id, createdById: finance.id, updatedById: finance.id,
    },
  });
  customerId = customer.id;
});

afterAll(async () => {
  await runCleanupSteps([
    { name: "job messages by exact ids", run: () => prisma.message.deleteMany({ where: { id: { in: jobMessageIds } } }) },
    { name: "own entity messages", run: () => prisma.message.deleteMany({
      where: { OR: contractIds.map((id) => ({ entityKey: { contains: id } })) },
    }) },
    { name: "operation logs", run: () => prisma.operationLog.deleteMany({
      where: { OR: [
        { entity: "Invoice", entityId: { in: invoiceIds } },
        { entity: "Contract", entityId: { in: contractIds } },
        { entity: "Customer", entityId: customerId },
      ] },
    }) },
    { name: "invoice audit logs", run: () => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds } } }) },
    { name: "invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds } } }) },
    { name: "contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: contractIds } } }) },
    { name: "customer", run: () => prisma.customer.deleteMany({ where: { id: customerId } }) },
    { name: "verify TAG zero", run: async () => {
      const [customers, contracts, invoices] = await Promise.all([
        prisma.customer.count({ where: { code: { startsWith: TAG } } }),
        prisma.contract.count({ where: { contractNo: { startsWith: TAG } } }),
        prisma.invoice.count({ where: { invoiceNo: { startsWith: TAG } } }),
      ]);
      if (customers + contracts + invoices !== 0) {
        throw new Error(`F15 leftover customers=${customers}, contracts=${contracts}, invoices=${invoices}`);
      }
    } },
  ], () => prisma.$disconnect());
});

describe("未开票五个消费者统一 startDate、东八区日差与净额容差", () => {
  it("service 直调 thresholdDays 也仅接受 1-365 整数", async () => {
    for (const thresholdDays of [0, 1.5, 366, Number.NaN]) {
      await expect(getUninvoicedContracts(finance, { customerId, thresholdDays })).rejects.toMatchObject({
        status: 400,
        errorCode: "VALIDATION_FAILED",
      });
    }
  });

  it("A 签订早但生效未满；B/C 超期未开票；D 已有有效开票", async () => {
    await ensureConfigFresh();
    const thresholdDays = getConfig<number>("linkage.noInvoiceDays") ?? 30;
    const now = new Date();
    const oldDays = thresholdDays + 10;
    const youngDays = Math.max(0, thresholdDays - 2);
    const oldDate = new Date(now.getTime() - oldDays * DAY_MS);
    const youngDate = new Date(now.getTime() - youngDays * DAY_MS);
    const veryOldSignDate = new Date(now.getTime() - (thresholdDays + 30) * DAY_MS);
    const endDate = new Date(now.getTime() + 365 * DAY_MS);

    async function mkContract(label: string, signDate: Date, startDate: Date) {
      const row = await prisma.contract.create({
        data: {
          contractNo: `${TAG}-CT-${label}`, customerId, customerName: `${TAG}-客户`, title: `${TAG}-${label}`,
          serviceType: "OTHER", signDate, startDate, endDate, totalAmount: "10000", taxRate: "0.06",
          taxAmount: "566.04", amountExcludingTax: "9433.96", paymentMethod: "LUMP_SUM", status: "ACTIVE",
          ownerUserId: finance.id, signerId: finance.id, attachments: [],
          createdById: finance.id, updatedById: finance.id,
        },
      });
      contractIds.push(row.id);
      return row;
    }
    async function mkInvoice(contractId: string, label: string, amount: string, status: string) {
      const row = await prisma.invoice.create({
        data: {
          invoiceNo: `${TAG}-INV-${label}`, contractId, customerId, customerName: `${TAG}-客户`,
          invoiceType: "VAT_GENERAL", amount, taxRate: "0.06",
          taxAmount: new Prisma.Decimal(amount).mul("0.06").div("1.06").toDecimalPlaces(2),
          amountExcludingTax: new Prisma.Decimal(amount).div("1.06").toDecimalPlaces(2),
          applyDate: oldDate, actualIssueDate: oldDate, titleType: "COMPANY", titleName: `${TAG}-客户`,
          status, applicantUserId: finance.id, financeUserId: finance.id,
          attachments: [], createdById: finance.id, updatedById: finance.id,
        },
      });
      invoiceIds.push(row.id);
      return row;
    }

    const a = await mkContract("A", veryOldSignDate, youngDate);
    const b = await mkContract("B", oldDate, oldDate);
    const c = await mkContract("C", oldDate, oldDate);
    const d = await mkContract("D", oldDate, oldDate);
    for (const [contract, label, negative] of [[b, "B", "1000"], [c, "C", "999.99"], [d, "D", "999.98"]] as const) {
      await mkInvoice(contract.id, `${label}-POS`, "1000", "RED_FLUSHED");
      await mkInvoice(contract.id, `${label}-NEG`, `-${negative}`, "ISSUED");
    }

    const [list, overviewA, overviewB, overviewC, overviewD, todos] = await Promise.all([
      getUninvoicedContracts(finance, { customerId, thresholdDays, limit: 20 }),
      getContractOverview(finance, a.id),
      getContractOverview(finance, b.id),
      getContractOverview(finance, c.id),
      getContractOverview(finance, d.id),
      getMyTodos(finance),
    ]);
    const beforeJob = new Set((await prisma.message.findMany({ select: { id: true } })).map((row) => row.id));
    await runDailyLinkageCheck(now);
    const afterJob = await prisma.message.findMany({ select: { id: true } });
    jobMessageIds.push(...afterJob.filter((row) => !beforeJob.has(row.id)).map((row) => row.id));

    const rows = new Map(list.map((row) => [row.contractId, row]));
    expect(new Set(rows.keys())).toEqual(new Set([a.id, b.id, c.id]));
    expect(rows.get(a.id)).toMatchObject({
      daysSinceStart: businessDayDiff(new Date(), youngDate),
      isOverdue: false,
    });
    expect(rows.get(b.id)).toMatchObject({ daysSinceStart: oldDays, isOverdue: true });
    expect(rows.get(c.id)).toMatchObject({ daysSinceStart: oldDays, isOverdue: true });

    expect([overviewA.warnings.noInvoice, overviewB.warnings.noInvoice, overviewC.warnings.noInvoice, overviewD.warnings.noInvoice])
      .toEqual([false, true, true, false]);
    const todoIds = new Set(todos.filter((row) => row.type === "no_invoice").map((row) => row.contractId));
    expect(new Set([...todoIds].filter((id) => contractIds.includes(id)))).toEqual(new Set([b.id, c.id]));

    const netById = new Map([[a.id, "0"], [b.id, "0"], [c.id, "0.01"], [d.id, "0.02"]]);
    const dashboard = await prisma.contract.findMany({ where: { id: { in: contractIds } } });
    const dashboardIds = dashboard.filter((row) => classifyContractActionCategory({
      id: row.id, startDate: row.startDate, endDate: row.endDate,
      totalAmount: row.totalAmount, invoicedAmount: netById.get(row.id)!,
    }, new Set(), thresholdDays, now) === "contract-uninvoiced").map((row) => row.id);
    expect(new Set(dashboardIds)).toEqual(new Set([b.id, c.id]));

    const jobRows = await prisma.message.findMany({
      where: { type: "LINKAGE_NO_INVOICE", OR: contractIds.map((id) => ({ entityKey: { contains: id } })) },
    });
    const jobContractIds = new Set(contractIds.filter((id) => jobRows.some((row) => row.entityKey?.includes(id))));
    expect(jobContractIds).toEqual(new Set([b.id, c.id]));
  }, 30_000);
});
