import { afterAll, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/types/session";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...mod,
    requireSession: async (): Promise<SessionUser> => {
      if (!sessionHolder.actor) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
      return sessionHolder.actor;
    },
  };
});
import { PUT } from "@/app/api/payments/[id]/allocations/route";
const TAG = `T7RT${Date.now().toString(36).toUpperCase()}`;
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const paymentIds: string[] = [];
async function actor(roleCode: "FINANCE" | "SALES"): Promise<SessionUser> {
  const u = await prisma.user.findFirstOrThrow({ where: { role: { code: roleCode }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } });
  return { ...u, email: u.email ?? `${u.employeeNo}@example.test`, roleCode, permissions: [] };
}
async function seed() {
  const owner = await actor("FINANCE");
  const cust = await prisma.customer.create({ data: { code: `${TAG}-C`, name: `${TAG}-客户`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718881212", ownerUserId: owner.id, createdById: owner.id, updatedById: owner.id } });
  customerIds.push(cust.id);
  const ct = await prisma.contract.create({ data: { contractNo: `${TAG}-CT`, customerId: cust.id, customerName: cust.name, title: `${TAG}-合同`, serviceType: "OTHER", signDate: new Date("2026-01-01Z"), startDate: new Date("2026-01-01Z"), endDate: new Date("2027-01-01Z"), totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62", paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: owner.id, signerId: owner.id, attachments: [], createdById: owner.id, updatedById: owner.id } });
  contractIds.push(ct.id);
  const mkInv = (s: string) => prisma.invoice.create({ data: { invoiceNo: `${TAG}-${s}`, contractId: ct.id, customerId: cust.id, customerName: cust.name, invoiceType: "VAT_GENERAL", amount: "10000", taxRate: "0.06", taxAmount: "566.04", amountExcludingTax: "9433.96", applyDate: new Date("2026-02-01Z"), actualIssueDate: new Date("2026-02-01Z"), titleType: "COMPANY", titleName: cust.name, status: "ISSUED", applicantUserId: owner.id, attachments: [], createdById: owner.id, updatedById: owner.id } });
  const invA = await mkInv("A");
  const invB = await mkInv("B");
  invoiceIds.push(invA.id, invB.id);
  const mkPay = (s: string, status: string) => prisma.payment.create({ data: { paymentNo: `${TAG}-P${s}`, customerId: cust.id, contractId: ct.id, invoiceId: invA.id, amount: "1000", receivedAt: new Date("2026-03-01Z"), method: "BANK_TRANSFER", status, recorderUserId: owner.id, createdById: owner.id, updatedById: owner.id } });
  const pOk = await mkPay("OK", "CONFIRMED");
  const pPlan = await mkPay("PL", "PLANNED");
  paymentIds.push(pOk.id, pPlan.id);
  return { invA, invB, pOk, pPlan };
}
function req(id: string, body: unknown): [Request, { params: Promise<{ id: string }> }] {
  return [
    new Request(`http://localhost/api/payments/${id}/allocations`, { method: "PUT", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ id }) },
  ];
}
afterAll(async () => {
  const none = ["__none__"];
  await runCleanupSteps([
    { name: "pa", run: () => prisma.paymentAllocation.deleteMany({ where: { paymentId: { in: paymentIds.length ? paymentIds : none } } }) },
    { name: "logs", run: () => prisma.operationLog.deleteMany({ where: { entityId: { in: [...paymentIds, ...invoiceIds, ...contractIds, ...customerIds] } } }) },
    { name: "pay", run: () => prisma.payment.deleteMany({ where: { id: { in: paymentIds.length ? paymentIds : none } } }) },
    { name: "inv", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : none } } }) },
    { name: "ct", run: () => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : none } } }) },
    { name: "cust", run: () => prisma.customer.deleteMany({ where: { id: { in: customerIds.length ? customerIds : none } } }) },
  ], () => prisma.$disconnect());
});
describe("PUT /api/payments/[id]/allocations 薄路由", () => {
  it("401/403/Zod 400 与合法 PUT 返回 getPayment 最新分摊详情、领域错误 422", async () => {
    const { invA, invB, pOk, pPlan } = await seed();
    sessionHolder.actor = null;
    expect((await PUT(...req(pOk.id, { allocations: [] }))).status).toBe(401);
    sessionHolder.actor = await actor("SALES");
    expect((await PUT(...req(pOk.id, { allocations: [{ invoiceId: invA.id, amount: "100" }] }))).status).toBe(403);
    sessionHolder.actor = await actor("FINANCE");
    expect((await PUT(...req(pOk.id, {}))).status).toBe(400);
    expect((await PUT(...req(pOk.id, "{bad json"))).status).toBe(400);
    expect((await PUT(...req(pOk.id, { allocations: Array.from({ length: 101 }, (_, i) => ({ invoiceId: `i${i}`, amount: "1" })) }))).status).toBe(400);
    expect((await PUT(...req(pOk.id, { allocations: [{ invoiceId: invA.id, amount: "0" }] }))).status).toBe(422);
    expect((await PUT(...req(pPlan.id, { allocations: [{ invoiceId: invA.id, amount: "10" }] }))).status).toBe(422);
    expect((await PUT(...req(pOk.id, { allocations: [{ invoiceId: invA.id, amount: "10" }, { invoiceId: invA.id, amount: "20" }] }))).status).toBe(422);
    const okRes = await PUT(...req(pOk.id, { allocations: [{ invoiceId: invA.id, amount: "300" }, { invoiceId: invB.id, amount: "200" }] }));
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.code).toBe(0);
    expect(body.data.id).toBe(pOk.id);
    expect(body.data.invoiceId).toBeNull();
    expect(body.data.allocations).toHaveLength(2);
    expect(body.data.allocations[0].invoice.applicationNo).toBeTruthy();
  });
});
