import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import type { DunningCreateInput } from "@/lib/validators/dunning";
const TAG = `T6D${Date.now().toString(36).toUpperCase()}`;
let adminUser: SessionUser | null = null;
let financeUser: SessionUser | null = null;
let salesUser: SessionUser | null = null;
let expertUser: SessionUser | null = null;
let otherSalesId: string | null = null;
let salesCustId = "", otherCustId = "";
let salesInvId = "", otherInvId = "", deletedInvId = "";
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const noteIds: string[] = [];
const createdUserIds: string[] = [];
const validInput: DunningCreateInput = { status: "CONTACTED", channel: "PHONE", lastContactAt: "2026-08-20T10:00:00+08:00", promisedDate: "2026-09-15", remark: "已电话沟通客户承诺月底前付款" };
const toUser = (u: { id: string; employeeNo: string; name: string; email: string | null }, roleCode: SessionUser["roleCode"]): SessionUser => ({
  ...u, email: u.email ?? `${u.employeeNo}@example.test`, roleCode, permissions: [],
});
beforeAll(async () => {
  const rows = await Promise.all(["ADMIN", "FINANCE", "SALES", "EXPERT"].map((code) =>
    prisma.user.findFirst({ where: { role: { code }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } }),
  ));
  if (rows.some((r) => !r)) return;
  adminUser = toUser(rows[0]!, "ADMIN");
  financeUser = toUser(rows[1]!, "FINANCE");
  salesUser = toUser(rows[2]!, "SALES");
  expertUser = toUser(rows[3]!, "EXPERT");
  const other = await prisma.user.create({
    data: { employeeNo: `${TAG}-S2`, name: `${TAG}-另一销售`, email: `${TAG}-s2@example.test`, passwordHash: "not-valid", role: { connect: { code: "SALES" } }, status: "ACTIVE" },
  });
  otherSalesId = other.id;
  createdUserIds.push(other.id);
  const mkC = async (key: string, ownerId: string) => {
    const c = await prisma.customer.create({
      data: { code: `${TAG}-${key}`, name: `${TAG}-${key}客户`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718880099", ownerUserId: ownerId, createdById: adminUser!.id, updatedById: adminUser!.id },
    });
    customerIds.push(c.id);
    return c;
  };
  const cs = await mkC("SC", salesUser.id);
  const co = await mkC("OC", otherSalesId);
  salesCustId = cs.id;
  otherCustId = co.id;
  const mkCt = async (key: string, custId: string, custName: string, ownerId: string) => {
    const ct = await prisma.contract.create({
      data: {
        contractNo: `${TAG}-${key}`, customerId: custId, customerName: custName, title: `${TAG}-${key}合同`, serviceType: "OTHER",
        signDate: new Date(), startDate: new Date(), endDate: new Date(Date.now() + 90 * 86400000), totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62",
        paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: ownerId, signerId: ownerId, attachments: [], createdById: adminUser!.id, updatedById: adminUser!.id,
      },
    });
    contractIds.push(ct.id);
    return ct;
  };
  const cts = await mkCt("SCT", salesCustId, cs.name, salesUser.id);
  const cto = await mkCt("OCT", otherCustId, co.name, otherSalesId);
  const mkInv = async (suffix: string, ctId: string, custId: string, custName: string, deleted = false) => {
    const inv = await prisma.invoice.create({
      data: {
        invoiceNo: `${TAG}-${suffix}`, contractId: ctId, customerId: custId, customerName: custName, invoiceType: "VAT_GENERAL",
        amount: new Prisma.Decimal("50000"), taxRate: new Prisma.Decimal("0.06"), taxAmount: new Prisma.Decimal("2830.19"), amountExcludingTax: new Prisma.Decimal("47169.81"),
        applyDate: new Date(), actualIssueDate: new Date(), dueDate: new Date(Date.now() + 10 * 86400000), titleType: "COMPANY", titleName: custName,
        status: "ISSUED", applicantUserId: adminUser!.id, financeUserId: financeUser!.id, attachments: [], createdById: adminUser!.id, updatedById: adminUser!.id,
        ...(deleted ? { deletedAt: new Date() } : {}),
      },
    });
    invoiceIds.push(inv.id);
    return inv;
  };
  salesInvId = (await mkInv("SI", cts.id, salesCustId, cs.name)).id;
  otherInvId = (await mkInv("OI", cto.id, otherCustId, co.name)).id;
  deletedInvId = (await mkInv("DI", cts.id, salesCustId, cs.name, true)).id;
});
afterAll(async () => {
  const errs: unknown[] = [];
  const step = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { errs.push(e); } };
  await step(() => prisma.dunningNote.deleteMany({ where: { OR: [{ invoiceId: { in: invoiceIds.length ? invoiceIds : ["__none__"] } }, { actorId: { in: createdUserIds.length ? createdUserIds : ["__none__"] } }] } }));
  await step(() => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds.length ? invoiceIds : ["__none__"] } } }));
  const entityIds = [...noteIds, ...invoiceIds, ...contractIds, ...customerIds];
  if (entityIds.length) await step(() => prisma.operationLog.deleteMany({ where: { entityId: { in: entityIds } } }));
  if (createdUserIds.length) await step(() => prisma.operationLog.deleteMany({ where: { actorId: { in: createdUserIds } } }));
  await step(() => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : ["__none__"] } } }));
  await step(() => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : ["__none__"] } } }));
  await step(() => prisma.customer.deleteMany({ where: { id: { in: customerIds.length ? customerIds : ["__none__"] } } }));
  if (createdUserIds.length) await step(() => prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }));
  await prisma.$disconnect().catch(() => {});
  if (errs.length) throw new AggregateError(errs, `dunning 测试清理失败 ${errs.length} 步`);
});
async function svc() {
  return import("@/server/services/invoice/dunning");
}
async function val() {
  return import("@/lib/validators/dunning");
}
describe("催收跟进 validator 与权限、append-only 闭环", () => {
  it("dunningCreateSchema 严格校验状态/渠道枚举与 remark 长度", async () => {
    const { dunningCreateSchema } = await val();
    expect(dunningCreateSchema.safeParse(validInput).success).toBe(true);
    expect(dunningCreateSchema.safeParse({ ...validInput, status: "BAD" }).success).toBe(false);
    expect(dunningCreateSchema.safeParse({ ...validInput, channel: "SMS" }).success).toBe(false);
    expect(dunningCreateSchema.safeParse({ ...validInput, remark: "x".repeat(1001) }).success).toBe(false);
  });

  it("财务登记催收记录落库并写同事务审计；列表最新在前且带跟进人姓名，追加式不提供删除路由", async () => {
    const s = await svc();
    const n1 = await s.createDunningNote(financeUser!, salesInvId, validInput);
    noteIds.push(n1.id);
    expect(n1.actorId).toBe(financeUser!.id);
    expect(n1.status).toBe("CONTACTED");
    expect(n1.channel).toBe("PHONE");
    expect(n1.promisedDate).not.toBeNull();
    const n2 = await s.createDunningNote(adminUser!, salesInvId, { status: "PROMISED", channel: "WECHAT" });
    noteIds.push(n2.id);
    expect(n2.promisedDate).toBeNull();
    expect(n2.remark).toBeNull();
    expect(new Date(n2.lastContactAt).getTime()).toBeGreaterThan(new Date(n1.lastContactAt).getTime() - 1000);

    const list = await s.listDunningNotes(financeUser!, salesInvId);
    const mine = list.filter((x) => noteIds.includes(x.id));
    expect(mine.map((x) => x.id)).toEqual([n2.id, n1.id].filter((id) => list.some((l) => l.id === id)));
    expect(list[0]!.actorName).toBeTruthy();
    expect(await prisma.operationLog.count({ where: { entity: "DunningNote", entityId: { in: [n1.id, n2.id] }, action: "DUNNING_NOTE_CREATE" } })).toBe(2);

    const routeMod = await import("@/app/api/invoices/[id]/dunning/route");
    expect(typeof routeMod.GET).toBe("function");
    expect(typeof routeMod.POST).toBe("function");
    const exported = Object.keys(routeMod);
    expect(exported).not.toContain("DELETE");
    expect(exported).not.toContain("PUT");
    expect(exported).not.toContain("PATCH");
    expect("deleteDunningNote" in s).toBe(false);
  });

  it("SALES 可在自己负责合同发票登记催收（有 PAYMENT.CREATE），不可在他人合同登记；EXPERT 默认无 PAYMENT.CREATE 被拒", async () => {
    const s = await svc();
    const own = await s.createDunningNote(salesUser!, salesInvId, { ...validInput, remark: `${TAG}-销售本人跟进` });
    noteIds.push(own.id);
    expect(own.actorId).toBe(salesUser!.id);
    await expect(s.createDunningNote(salesUser!, otherInvId, validInput)).rejects.toMatchObject({ status: 403 });
    await expect(s.createDunningNote(expertUser!, salesInvId, validInput)).rejects.toMatchObject({ status: 403 });
  });

  it("软删或不存在发票登记/查询均返回 404", async () => {
    const s = await svc();
    await expect(s.createDunningNote(financeUser!, deletedInvId, validInput)).rejects.toMatchObject({ status: 404 });
    await expect(s.listDunningNotes(financeUser!, deletedInvId)).rejects.toMatchObject({ status: 404 });
    await expect(s.createDunningNote(financeUser!, "no-such-invoice-000", validInput)).rejects.toMatchObject({ status: 404 });
    await expect(s.listDunningNotes(financeUser!, "no-such-invoice-000")).rejects.toMatchObject({ status: 404 });
  });

  it("非法承诺日期/联系时间返回 400，空白备注归一 null，只读角色可查列表", async () => {
    const s = await svc();
    await expect(s.createDunningNote(financeUser!, salesInvId, { ...validInput, promisedDate: "2026-02-30" })).rejects.toMatchObject({ status: 400 });
    await expect(s.createDunningNote(financeUser!, salesInvId, { ...validInput, promisedDate: "2026-02-30T10:00:00+08:00" })).rejects.toMatchObject({ status: 400 });
    await expect(s.createDunningNote(financeUser!, salesInvId, { ...validInput, lastContactAt: "not-a-date" })).rejects.toMatchObject({ status: 400 });
    await expect(s.createDunningNote(financeUser!, salesInvId, { ...validInput, lastContactAt: "2026-02-30T10:00:00+08:00" })).rejects.toMatchObject({ status: 400 });
    const n = await s.createDunningNote(financeUser!, salesInvId, { ...validInput, remark: "   " });
    noteIds.push(n.id);
    expect(n.remark).toBeNull();
    const expertList = await s.listDunningNotes(expertUser!, salesInvId); // EXPERT 有 INVOICE.READ（或默认只读）则返回；若 DB 配置无权限会 403
    expect(Array.isArray(expertList)).toBe(true);
  });

  it("直接调用 service 也不能绕过枚举与非法 JSON 日期校验", async () => {
    const s = await svc();
    await expect(
      s.createDunningNote(financeUser!, salesInvId, { ...validInput, status: "INVALID_STATUS" as never }),
    ).rejects.toMatchObject({ issues: expect.any(Array) });
    await expect(
      s.createDunningNote(financeUser!, salesInvId, { ...validInput, channel: "SMS" as never }),
    ).rejects.toMatchObject({ issues: expect.any(Array) });
  });

  it("空白 promisedDate 在 schema 与 service 中统一归一化为 null，非法真实日期仍 400", async () => {
    const { dunningCreateSchema } = await val();
    const parsed = dunningCreateSchema.safeParse({ ...validInput, promisedDate: "   " });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.promisedDate).toBeNull();
    const s = await svc();
    const n = await s.createDunningNote(financeUser!, salesInvId, { ...validInput, promisedDate: "" });
    noteIds.push(n.id);
    expect(n.promisedDate).toBeNull();
    await expect(s.createDunningNote(financeUser!, salesInvId, { ...validInput, promisedDate: "2026-02-30" })).rejects.toMatchObject({ status: 400 });
  });

  it("历史跟进列表不因超过 100 条而静默截断", async () => {
    const s = await svc();
    const marker = `${TAG}-批量历史跟进`;
    await prisma.dunningNote.createMany({
      data: Array.from({ length: 105 }, (_, i) => ({
        invoiceId: salesInvId,
        status: "CONTACTED",
        channel: "PHONE",
        lastContactAt: new Date(Date.UTC(2026, 7, 1, 8, 0, i)),
        remark: marker,
        actorId: financeUser!.id,
      })),
    });
    const list = await s.listDunningNotes(financeUser!, salesInvId);
    expect(list.filter((x) => x.remark === marker)).toHaveLength(105);
  });

  it("DunningNote 表对 qt_app 具备运行读权限（SET LOCAL ROLE 验证后回滚）", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE qt_app`;
        await tx.dunningNote.count();
        throw new Error("__ROLLBACK_DUNNING_GRANT__");
      }),
    ).rejects.toThrow("__ROLLBACK_DUNNING_GRANT__");
  });
});
