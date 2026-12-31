import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { softDeleteAttachment } from "@/server/storage/presign";
import { enqueueTaskRow, runClaimedAiTask } from "@/server/services/ai/task-runner";
import { recordPrefillOutcome } from "@/server/services/ai/prefill-outcome";
const TAG = `AI-DB-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const ids: string[] = [];
const attIds: string[] = [];
let userId = "";
let dbReachable = false;
beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    return;
  }
  const u = await prisma.user.findFirst({ where: { deletedAt: null, status: "ACTIVE", isSystem: false }, select: { id: true } });
  userId = u?.id ?? "";
});
afterAll(async () => {
  if (dbReachable) {
    if (ids.length) await prisma.aiTask.deleteMany({ where: { id: { in: ids } } });
    if (attIds.length) await prisma.attachment.deleteMany({ where: { id: { in: attIds } } });
  }
  await prisma.$disconnect();
});
describe("AI 任务与 OCR 持久化 (真实 PG)", () => {
  it("并发相同 activeKey 入队只建 1 行, 双方拿到同一任务", async () => {
    if (!dbReachable || !userId) return;
    const key = `${TAG}-concurrent`;
    const [a, b] = await Promise.all([
      enqueueTaskRow({ kind: "CONTRACT_PREFILL", userId, cacheScope: "s1", inputFingerprint: "fp1", activeKey: key, hourlyLimit: 100 }),
      enqueueTaskRow({ kind: "CONTRACT_PREFILL", userId, cacheScope: "s1", inputFingerprint: "fp1", activeKey: key, hourlyLimit: 100 })
    ]);
    ids.push(a.task.id, b.task.id);
    expect(a.task.id).toBe(b.task.id);
    expect(await prisma.aiTask.count({ where: { dedupeKey: key } })).toBe(1);
  });
  it("租约执行成功写入 SUCCEEDED 并原子释放 dedupeKey", async () => {
    if (!dbReachable || !userId) return;
    const row = await prisma.aiTask.create({
      data: { kind: "CONTRACT_PREFILL", status: "RUNNING", stage: "RUNNING", dedupeKey: `${TAG}-lease`, inputFingerprint: "fp", cacheScope: "s", requestedById: userId, attemptCount: 1, maxAttempts: 2, leaseUntil: new Date(Date.now() + 60_000) }
    });
    ids.push(row.id);
    await runClaimedAiTask(row, async () => ({ result: { hello: "world" }, usageLogId: null }));
    const done = await prisma.aiTask.findUniqueOrThrow({ where: { id: row.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.dedupeKey).toBeNull();
    expect(done.result).toEqual({ hello: "world" });
  });
  it("软删附件在同一事务删除派生 OCR 全文, 不泄露残留缓存", async () => {
    if (!dbReachable || !userId) return;
    const att = await prisma.attachment.create({
      data: { uploadCompletedAt: new Date(), objectKey: `${TAG}/file.pdf`, bucket: "test", originalName: "测试合同.pdf", mimeType: "application/pdf", size: 100, uploadedById: userId }
    });
    attIds.push(att.id);
    await prisma.contractOcrResult.create({
      data: { attachmentId: att.id, sha256: "a".repeat(64), textSha256: "b".repeat(64), mimeType: "application/pdf", pageCount: 1, pages: [{ page: 1, text: "内部条款原文" }] }
    });
    await softDeleteAttachment(att.id, userId);
    expect(await prisma.contractOcrResult.count({ where: { attachmentId: att.id } })).toBe(0);
    expect((await prisma.attachment.findUniqueOrThrow({ where: { id: att.id } })).deletedAt).not.toBeNull();
  });
  it("预填采纳统计只统计用户实际勾选的可应用字段并区分保留/修改", async () => {
    if (!dbReachable || !userId) return;
    const t = await prisma.aiTask.create({
      data: {
        kind: "CONTRACT_PREFILL", status: "SUCCEEDED", stage: "DONE", inputFingerprint: "fp", cacheScope: "s",
        requestedById: userId, mode: "CREATE", entityType: "Attachment", entityId: "a-x",
        result: { fields: [{ name: "title", applicable: true, value: "AI 标题" }, { name: "totalAmount", applicable: true, value: 1000 }, { name: "remark", applicable: false, value: null }] }
      }
    });
    ids.push(t.id);
    await recordPrefillOutcome({
      userId, taskId: t.id, appliedFields: ["title", "totalAmount", "remark"], mode: "CREATE", targetContractId: "c-out",
      saved: { title: "AI 标题", totalAmount: new Prisma.Decimal("1000.00"), remark: "不应统计" }
    });
    const out = (await prisma.aiTask.findUniqueOrThrow({ where: { id: t.id } })).outcome as Record<string, unknown>;
    expect(out).toMatchObject({ appliedCount: 2, unchangedCount: 2, modifiedCount: 0 });
  });
});
