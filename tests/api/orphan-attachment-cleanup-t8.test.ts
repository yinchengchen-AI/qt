import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { prisma } from "@/server/db/prisma";
import { assertAllowedTestDatabaseUrl } from "@/tests/helpers/test-db-guard";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

assertAllowedTestDatabaseUrl(process.env.DATABASE_URL);

const TAG = `T8OA${Date.now().toString(36).toUpperCase()}`;
const NOW = new Date();
const OLD = new Date(NOW.getTime() - 8 * 86_400_000);
const RECENT = new Date(NOW.getTime() - 86_400_000);
let adminId = "";
let customerId = "";
let orphanId = "";
let alreadyDeletedId = "";
const attachmentIds: string[] = [];
const contractIds: string[] = [];
const invoiceIds: string[] = [];
const aiTaskIds: string[] = [];

async function loadScript() {
  return import("@/scripts/ops/cleanup-orphan-attachments").catch(() => null);
}

async function makeAttachment(label: string, options: {
  uploadedAt?: Date;
  deletedAt?: Date | null;
  contractId?: string | null;
  invoiceId?: string | null;
  objectKey?: string;
  isDeliverable?: boolean;
} = {}) {
  const attachment = await prisma.attachment.create({
    data: {
      objectKey: options.objectKey ?? `tmp/2026/06/${TAG}-${label}.txt`,
      bucket: "test-bucket",
      originalName: `${TAG}-${label}.txt`,
      mimeType: "text/plain",
      size: 1,
      uploadedById: adminId,
      uploadedAt: options.uploadedAt ?? OLD,
      deletedAt: options.deletedAt ?? null,
      contractId: options.contractId ?? null,
      invoiceId: options.invoiceId ?? null,
      isDeliverable: options.isDeliverable ?? false,
    },
  });
  attachmentIds.push(attachment.id);
  return attachment;
}

beforeAll(async () => {
  adminId = (await prisma.user.findFirstOrThrow({
    where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null },
    select: { id: true },
  })).id;
  const customer = await prisma.customer.create({
    data: {
      code: `${TAG}-C`,
      name: `${TAG}-客户`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "05718887777",
      ownerUserId: adminId,
      createdById: adminId,
      updatedById: adminId,
    },
  });
  customerId = customer.id;
  const makeContract = (suffix: string, deletedAt: Date | null = null) => prisma.contract.create({
    data: {
      contractNo: `${TAG}-${suffix}`,
      customerId,
      customerName: customer.name,
      title: `${TAG}-${suffix}`,
      serviceType: "OTHER",
      signDate: new Date("2026-01-01T00:00:00.000Z"),
      startDate: new Date("2026-01-01T00:00:00.000Z"),
      endDate: new Date("2027-01-01T00:00:00.000Z"),
      totalAmount: "1000",
      taxRate: "0.06",
      taxAmount: "56.60",
      amountExcludingTax: "943.40",
      paymentMethod: "LUMP_SUM",
      status: "DRAFT",
      ownerUserId: adminId,
      signerId: adminId,
      attachments: [],
      deletedAt,
      createdById: adminId,
      updatedById: adminId,
    },
  });
  const boundContract = await makeContract("BOUND");
  contractIds.push(boundContract.id);
  const invoice = await prisma.invoice.create({
    data: {
      invoiceNo: `${TAG}-INV`,
      contractId: boundContract.id,
      customerId,
      customerName: customer.name,
      invoiceType: "VAT_GENERAL",
      amount: "100",
      taxRate: "0.06",
      taxAmount: "5.66",
      amountExcludingTax: "94.34",
      applyDate: new Date("2026-01-01T00:00:00.000Z"),
      titleType: "COMPANY",
      titleName: customer.name,
      status: "DRAFT",
      applicantUserId: adminId,
      attachments: [],
      createdById: adminId,
      updatedById: adminId,
    },
  });
  invoiceIds.push(invoice.id);

  orphanId = (await makeAttachment("TRUE-ORPHAN")).id;
  await makeAttachment("RECENT", { uploadedAt: RECENT });
  await makeAttachment("CONTRACT-BOUND", { contractId: boundContract.id });
  await makeAttachment("INVOICE-BOUND", { invoiceId: invoice.id });
  await makeAttachment("NON-TMP", { objectKey: `contracts/${TAG}/old.txt` });
  alreadyDeletedId = (await makeAttachment("ALREADY-DELETED", { deletedAt: NOW })).id;
  await makeAttachment("DELIVERABLE", { isDeliverable: true });

  const jsonString = await makeAttachment("JSON-STRING");
  const jsonObject = await makeAttachment("JSON-OBJECT");
  const softDeletedParent = await makeContract("SOFT-DELETED-PARENT", NOW);
  contractIds.push(softDeletedParent.id);
  await prisma.contract.update({
    where: { id: softDeletedParent.id },
    data: { attachments: [jsonString.id, { id: jsonObject.id }] },
  });
  const aiReferenced = await makeAttachment("AI-REFERENCED");
  const task = await prisma.aiTask.create({
    data: {
      kind: "CONTRACT_PREFILL",
      status: "SUCCEEDED",
      inputFingerprint: `${TAG}-FP`,
      cacheScope: `${TAG}-SCOPE`,
      requestedById: adminId,
      entityType: "Attachment",
      entityId: aiReferenced.id,
      attachmentId: aiReferenced.id,
    },
  });
  aiTaskIds.push(task.id);
});

afterAll(async () => {
  const attachments = await prisma.attachment.findMany({ where: { objectKey: { contains: TAG } }, select: { id: true } });
  const allAttachmentIds = [...new Set([...attachmentIds, ...attachments.map((row) => row.id)])];
  await runCleanupSteps([
    { name: "cleanup audit", run: () => prisma.operationLog.deleteMany({ where: { entity: "Attachment", entityId: { in: allAttachmentIds.length ? allAttachmentIds : ["__none__"] } } }) },
    { name: "cleanup AI tasks", run: () => prisma.aiTask.deleteMany({ where: { id: { in: aiTaskIds.length ? aiTaskIds : ["__none__"] } } }) },
    { name: "cleanup attachments", run: () => prisma.attachment.deleteMany({ where: { id: { in: allAttachmentIds.length ? allAttachmentIds : ["__none__"] } } }) },
    { name: "invoice audit", run: () => prisma.invoiceAuditLog.deleteMany({ where: { invoiceId: { in: invoiceIds.length ? invoiceIds : ["__none__"] } } }) },
    { name: "invoices", run: () => prisma.invoice.deleteMany({ where: { id: { in: invoiceIds.length ? invoiceIds : ["__none__"] } } }) },
    { name: "contracts", run: () => prisma.contract.deleteMany({ where: { id: { in: contractIds.length ? contractIds : ["__none__"] } } }) },
    { name: "customer", run: () => customerId ? prisma.customer.deleteMany({ where: { id: customerId } }) : Promise.resolve() },
    { name: "verify TAG zero", run: async () => {
      const rows = await prisma.$queryRaw<Array<{ attachments: number; contracts: number; customers: number; tasks: number }>>`
        SELECT
          (SELECT count(*)::int FROM "Attachment" WHERE "objectKey" LIKE ${`%${TAG}%`}) AS attachments,
          (SELECT count(*)::int FROM "Contract" WHERE "contractNo" LIKE ${`${TAG}%`}) AS contracts,
          (SELECT count(*)::int FROM "Customer" WHERE code LIKE ${`${TAG}%`}) AS customers,
          (SELECT count(*)::int FROM "AiTask" WHERE "inputFingerprint" LIKE ${`${TAG}%`}) AS tasks
      `;
      expect(rows).toEqual([{ attachments: 0, contracts: 0, customers: 0, tasks: 0 }]);
    } },
  ], () => prisma.$disconnect());
});

describe("孤儿 tmp 附件清理真库保护", () => {
  it("dry-run 只发现真孤儿，所有引用/绑定/年龄保护有效且 DB/审计零写入", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    await expect(mod.runCleanupOrphanAttachments({ apply: false, olderThanDays: 0, candidateIds: [orphanId] })).rejects.toThrow();
    const result = await mod.runCleanupOrphanAttachments({ apply: false, now: NOW, candidateIds: attachmentIds });
    expect(result.mode).toBe("dry-run");
    expect(result.candidateCount).toBe(1);
    expect(result.deletedCount).toBe(0);
    expect(result.candidates).toEqual([{ id: orphanId, key: `tmp/2026/06/${TAG}-TRUE-ORPHAN.txt`, createdAt: OLD.toISOString() }]);
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: orphanId } })).deletedAt).toBeNull();
    expect(await prisma.operationLog.count({ where: { action: "ATTACHMENT_ORPHAN_CLEANUP", entityId: { in: attachmentIds } } })).toBe(0);
    const protectedRows = await prisma.attachment.findMany({ where: { id: { in: attachmentIds.filter((id) => id !== orphanId) } }, select: { deletedAt: true } });
    expect(protectedRows.filter((row) => row.deletedAt !== null)).toHaveLength(1);
  });

  it("CLI 默认/显式 dry-run 输出 JSON，非法 olderThanDays 非零退出", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL! };
    const dry = spawnSync("npx", ["tsx", "scripts/ops/cleanup-orphan-attachments.ts", "--dry-run", `--ids=${orphanId}`], {
      cwd: process.cwd(), env, encoding: "utf8", timeout: 30000,
    });
    expect(dry.status, dry.stderr).toBe(0);
    const lines = dry.stdout.trim().split("\n").filter(Boolean);
    const output = JSON.parse(lines.at(-1)!);
    expect(output).toMatchObject({ mode: "dry-run", candidateCount: 1, deletedCount: 0 });
    const defaultDry = spawnSync("npx", ["tsx", "scripts/ops/cleanup-orphan-attachments.ts", `--ids=${orphanId}`], {
      cwd: process.cwd(), env, encoding: "utf8", timeout: 30000,
    });
    expect(defaultDry.status, defaultDry.stderr).toBe(0);
    expect(JSON.parse(defaultDry.stdout.trim().split("\n").filter(Boolean).at(-1)!)).toMatchObject({ mode: "dry-run", deletedCount: 0 });
    const invalid = spawnSync("npx", ["tsx", "scripts/ops/cleanup-orphan-attachments.ts", "--older-than-days=0", `--ids=${orphanId}`], {
      cwd: process.cwd(), env, encoding: "utf8", timeout: 30000,
    });
    expect(invalid.status).not.toBe(0);
  });

  it("apply 仅软删真孤儿并写 1 条审计，第二次候选为 0，其他 fixture 均不新增删除时间", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    const result = await mod.runCleanupOrphanAttachments({ apply: true, now: NOW, actorId: adminId, candidateIds: attachmentIds });
    expect(result).toMatchObject({ mode: "apply", candidateCount: 1, deletedCount: 1 });
    expect(result.candidates.map((row: { id: string }) => row.id)).toEqual([orphanId]);
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: orphanId } })).deletedAt?.toISOString()).toBe(NOW.toISOString());
    const otherRows = await prisma.attachment.findMany({ where: { id: { in: attachmentIds.filter((id) => id !== orphanId) } }, select: { id: true, deletedAt: true } });
    expect(otherRows.filter((row) => row.deletedAt !== null).map((row) => row.id)).toEqual([alreadyDeletedId]);
    const audits = await prisma.operationLog.findMany({ where: { action: "ATTACHMENT_ORPHAN_CLEANUP", entityId: { in: attachmentIds } } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: adminId, entity: "Attachment", entityId: orphanId, status: "SUCCESS" });
    expect(await mod.runCleanupOrphanAttachments({ apply: true, now: NOW, actorId: adminId, candidateIds: attachmentIds })).toMatchObject({ candidateCount: 0, deletedCount: 0, candidates: [] });
  });
});
