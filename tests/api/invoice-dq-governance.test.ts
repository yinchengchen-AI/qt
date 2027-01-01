import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";
import { DQ_ISSUE_CODES } from "@/lib/invoice/data-quality";
const TAG = `T6DQG${Date.now().toString(36).toUpperCase()}`;
let adminUser: SessionUser | null = null;
let financeUser: SessionUser | null = null;
let salesUser: SessionUser | null = null;
const customerIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
let baselineReclassifyLogIds = new Set<string>();
let baselineLoaded = false;
async function ensureBaselineLogs() {
  if (baselineLoaded) return;
  const rows = await prisma.operationLog.findMany({ where: { action: "INVOICE_DQ_RECLASSIFY" }, select: { id: true } });
  baselineReclassifyLogIds = new Set(rows.map((r) => r.id));
  baselineLoaded = true;
}
type SnapshotIssue = {
  id: string; invoiceId: string; issueCode: string; status: string; detail: string | null;
  resolvedAt: Date | null; createdAt: Date; updatedAt: Date;
};
async function withDqSnapshot<T>(fn: () => Promise<T>): Promise<T> {
  const codes = [...DQ_ISSUE_CODES];
  const snapshot: SnapshotIssue[] = await prisma.invoiceDataQualityIssue.findMany({ where: { issueCode: { in: codes } } });
  const snapIds = new Set(snapshot.map((s) => s.id));
  try {
    return await fn();
  } finally {
    const current = await prisma.invoiceDataQualityIssue.findMany({ where: { issueCode: { in: codes } }, select: { id: true } });
    const extraIds = current.map((c) => c.id).filter((id) => !snapIds.has(id));
    const steps = [
      ...(extraIds.length
        ? [{ name: "delete extra DQ rows", run: () => prisma.invoiceDataQualityIssue.deleteMany({ where: { id: { in: extraIds } } }) }]
        : []),
      ...snapshot.map((s, i) => ({
        name: `restore DQ snapshot ${i}`,
        run: () => prisma.invoiceDataQualityIssue.update({
          where: { id: s.id },
          data: { status: s.status, detail: s.detail, resolvedAt: s.resolvedAt, updatedAt: s.updatedAt },
        }),
      })),
    ];
    await runCleanupSteps(steps);
  }
}
beforeAll(async () => {
  await ensureBaselineLogs();
});
async function ensureUsers() {
  if (adminUser && financeUser && salesUser) return;
  const rows = await Promise.all(["ADMIN", "FINANCE", "SALES"].map((code) =>
    prisma.user.findFirstOrThrow({ where: { role: { code }, deletedAt: null, status: "ACTIVE" }, select: { id: true, employeeNo: true, name: true, email: true } }),
  ));
  const mk = (i: number, role: SessionUser["roleCode"]): SessionUser => ({ ...rows[i]!, email: rows[i]!.email ?? "u@example.test", roleCode: role, permissions: [] });
  adminUser = mk(0, "ADMIN");
  financeUser = mk(1, "FINANCE");
  salesUser = mk(2, "SALES");
}
async function mkIssued(suffix: string, opts: { invoiceNo?: string; remark?: string | null; actualIssueDate?: Date } = {}) {
  const c = await prisma.customer.create({
    data: { code: `${TAG}-${suffix}`, name: `${TAG}-${suffix}客户`, customerType: "ENTERPRISE", province: "浙江省", city: "杭州市", contactPhone: "05718880011", ownerUserId: adminUser!.id, createdById: adminUser!.id, updatedById: adminUser!.id },
  });
  customerIds.push(c.id);
  const ct = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-${suffix}-CT`, customerId: c.id, customerName: c.name, title: `${TAG}-合同`, serviceType: "OTHER",
      signDate: new Date(), startDate: new Date(), endDate: new Date(Date.now() + 60 * 86400000), totalAmount: "100000", taxRate: "0.06", taxAmount: "5660.38", amountExcludingTax: "94339.62",
      paymentMethod: "LUMP_SUM", status: "ACTIVE", ownerUserId: adminUser!.id, signerId: adminUser!.id, attachments: [], createdById: adminUser!.id, updatedById: adminUser!.id,
    },
  });
  contractIds.push(ct.id);
  const inv = await prisma.invoice.create({
    data: {
      invoiceNo: opts.invoiceNo ?? `${TAG}-${suffix}-INV`, contractId: ct.id, customerId: c.id, customerName: c.name, invoiceType: "VAT_GENERAL",
      amount: "1000", taxRate: "0.06", taxAmount: "56.60", amountExcludingTax: "943.40", applyDate: new Date(),
      actualIssueDate: opts.actualIssueDate ?? new Date("2026-08-01T00:00:00Z"), titleType: "COMPANY", titleName: c.name,
      status: "ISSUED", applicantUserId: adminUser!.id, financeUserId: financeUser!.id, remark: opts.remark ?? null, attachments: [], createdById: adminUser!.id, updatedById: adminUser!.id,
    },
  });
  invoiceIds.push(inv.id);
  return inv;
}
afterAll(async () => {
  const ids = [...invoiceIds, ...contractIds, ...customerIds];
  const none = ["__none__"];
  await runCleanupSteps([
    {
      name: "delete only test-created reclassify logs",
      run: async () => {
        if (!baselineLoaded) return;
        const current = await prisma.operationLog.findMany({ where: { action: "INVOICE_DQ_RECLASSIFY" }, select: { id: true } });
        const ownIds = current.map((r) => r.id).filter((id) => !baselineReclassifyLogIds.has(id));
        for (let i = 0; i < ownIds.length; i += 500) {
          await prisma.operationLog.deleteMany({ where: { id: { in: ownIds.slice(i, i + 500) } } });
        }
      },
    },
    { name: "delete fixture DQ", run: () => prisma.invoiceDataQualityIssue.deleteMany({ where: { invoiceId: { in: invoiceIds.length ? invoiceIds : none } } }) },
    { name: "delete fixture entity logs", run: () => (ids.length ? prisma.operationLog.deleteMany({ where: { entityId: { in: ids } } }) : Promise.resolve()) },
    { name: "delete fixture invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : none } } }) },
    { name: "delete fixture contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : none } } }) },
    { name: "delete fixture customers", run: () => prisma.customer.deleteMany({ where: { id: { in: customerIds.length ? customerIds : none } } }) },
    {
      name: "verify fixture customers cleaned",
      run: async () => {
        const left = await prisma.customer.count({ where: { code: { startsWith: TAG } } });
        if (left !== 0) throw new Error(`仍有 ${left} 个测试客户未清理`);
      },
    },
  ], () => prisma.$disconnect());
});
describe("在线数据质量重分类：权限、预览不写库、自动关闭/重开/幂等", () => {
  it("权限硬门：SALES 调用 service 也 403，FINANCE 可预览", async () => {
    await ensureUsers();
    const m = await import("@/server/services/invoice/data-quality");
    await expect(m.runInvoiceDqReclassify(salesUser!, { apply: false })).rejects.toMatchObject({ status: 403 });
    const r = await m.runInvoiceDqReclassify(financeUser!, { apply: false });
    expect(r.apply).toBe(false);
    expect(typeof r.issueRows).toBe("number");
    expect(r.issueRows).toBeGreaterThanOrEqual(0);
  });
  it("预览零写入 → apply 自动关闭 stale OPEN/重开 RESOLVED/新建 OPEN → 二次 apply 幂等全 0 → 条件消失再自动关闭", async () => {
    await ensureUsers();
    const m = await import("@/server/services/invoice/data-quality");
    await withDqSnapshot(async () => {
      const digits = String(Date.now()).slice(-8);
      const invPending = await mkIssued("PEND", { invoiceNo: `0000000${digits}` });
      const invNoInv = await mkIssued("NOINV", { remark: "客户明确不需要发票" });
      const invClean = await mkIssued("CLEAN");
      const stale = await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: invClean.id, issueCode: "NO_INVOICE_REQUIRED", status: "OPEN", detail: "旧误标" } });
      await prisma.invoiceDataQualityIssue.create({ data: { invoiceId: invNoInv.id, issueCode: "NO_INVOICE_REQUIRED", status: "RESOLVED", resolvedAt: new Date(), detail: "旧详情" } });
      const logsBeforePreview = await prisma.operationLog.count({ where: { action: "INVOICE_DQ_RECLASSIFY" } });
      const prev = await m.runInvoiceDqReclassify(financeUser!, { apply: false });
      expect(prev.apply).toBe(false);
      expect(prev.autoResolveCount).toBeGreaterThanOrEqual(1);
      expect(prev.reopenCount).toBeGreaterThanOrEqual(1);
      expect(prev.issueRows).toBeGreaterThanOrEqual(2);
      expect(await prisma.operationLog.count({ where: { action: "INVOICE_DQ_RECLASSIFY" } })).toBe(logsBeforePreview);
      expect((await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("OPEN");
      const applied = await m.runInvoiceDqReclassify(financeUser!, { apply: true });
      expect(applied.apply).toBe(true);
      expect(applied.createCount).toBeGreaterThanOrEqual(1);
      const pendIssue = await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { invoiceId_issueCode: { invoiceId: invPending.id, issueCode: "PENDING_INVOICE_NO" } } });
      expect(pendIssue.status).toBe("OPEN");
      const noInvIssue = await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { invoiceId_issueCode: { invoiceId: invNoInv.id, issueCode: "NO_INVOICE_REQUIRED" } } });
      expect(noInvIssue.status).toBe("OPEN");
      expect(noInvIssue.resolvedAt).toBeNull();
      const staleAfter = await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { id: stale.id } });
      expect(staleAfter.status).toBe("RESOLVED");
      expect(staleAfter.resolvedAt).not.toBeNull();
      const auditRow = await prisma.operationLog.findFirst({
        where: { action: "INVOICE_DQ_RECLASSIFY", entityId: "ONLINE_RECLASSIFY", actorId: financeUser!.id },
        orderBy: { at: "desc" },
      });
      expect(auditRow).not.toBeNull();
      expect(auditRow).toMatchObject({ entity: "InvoiceDataQualityIssue", entityId: "ONLINE_RECLASSIFY", actorId: financeUser!.id });
      const diff = auditRow?.diff as { before?: { issueRows?: number }; after?: { issueRows?: number } } | null;
      expect(typeof diff?.before?.issueRows).toBe("number");
      expect(typeof diff?.after?.issueRows).toBe("number");
      const second = await m.runInvoiceDqReclassify(financeUser!, { apply: true });
      expect(second.createCount + second.reopenCount + second.autoResolveCount + second.updateCount).toBe(0);
      await prisma.invoice.update({ where: { id: invPending.id }, data: { invoiceNo: `${TAG}-FIXED-NO` } });
      const previewResolve = await m.runInvoiceDqReclassify(financeUser!, { apply: false });
      expect(previewResolve.autoResolveCount).toBeGreaterThanOrEqual(1);
      await m.runInvoiceDqReclassify(financeUser!, { apply: true });
      expect((await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { id: pendIssue.id } })).status).toBe("RESOLVED");
    });
  });
  it("DB 回归：status=OPEN 但 resolvedAt 非空时 apply 清空 resolvedAt，详情未变也计入更新", async () => {
    await ensureUsers();
    const m = await import("@/server/services/invoice/data-quality");
    await withDqSnapshot(async () => {
      const inv = await mkIssued("OPENRES", { remark: "客户明确不需要发票" });
      const row = await prisma.invoiceDataQualityIssue.create({
        data: {
          invoiceId: inv.id,
          issueCode: "NO_INVOICE_REQUIRED",
          status: "OPEN",
          detail: "客户明确不需要发票",
          resolvedAt: new Date("2026-01-01T00:00:00.000Z"),
        },
      });
      const preview = await m.runInvoiceDqReclassify(financeUser!, { apply: false });
      expect(preview.updateCount).toBeGreaterThanOrEqual(1);
      expect((await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { id: row.id } })).resolvedAt?.getTime())
        .toBe(new Date("2026-01-01T00:00:00.000Z").getTime());
      const applied = await m.runInvoiceDqReclassify(financeUser!, { apply: true });
      expect(applied.updateCount).toBeGreaterThanOrEqual(1);
      const after = await prisma.invoiceDataQualityIssue.findUniqueOrThrow({ where: { id: row.id } });
      expect(after.status).toBe("OPEN");
      expect(after.resolvedAt).toBeNull();
      const second = await m.runInvoiceDqReclassify(financeUser!, { apply: true });
      expect(second.createCount + second.reopenCount + second.autoResolveCount + second.updateCount).toBe(0);
    });
  });
  it("CLI 分类脚本 --dry-run 子进程执行成功且打印的 issueRows 等于各 code count 之和（不再是 code 种类数）", async () => {
    const tsxBin = path.resolve("node_modules/.bin/tsx");
    const out = execFileSync(tsxBin, ["scripts/data-quality/classify-invoice-dq.ts", "--dry-run"], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL },
      encoding: "utf8",
      timeout: 60000,
    });
    const headMatch = /issueRows=(\d+)/.exec(out);
    expect(headMatch).not.toBeNull();
    const issueRows = Number(headMatch![1]);
    let sumCounts = 0;
    for (const line of out.split("\n")) {
      const m = /^\[([A-Z_]+)\] count=(\d+) /.exec(line.trim());
      if (m) sumCounts += Number(m[2]);
    }
    expect(issueRows).toBe(sumCounts);
    expect(out).toContain("mode=dry-run");
  });
});
