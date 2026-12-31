import { expect, test, type Page } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { loginCookiesOnce } from "./_auth";
import type { ContractReviewResult } from "@/server/services/ai/contract-review";
const TAG = `E2E-AI-REV-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
let salesId = "";
let customerId = "";
let contractId = "";
let attachmentId = "";
function tinyPdf(): Buffer {
  return Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n", "ascii");
}
test.beforeAll(async ({ browser }) => {
  await loginCookiesOnce(browser, "sales");
  const sales = await prisma.user.findFirstOrThrow({ where: { employeeNo: "sales", deletedAt: null }, select: { id: true } });
  salesId = sales.id;
  const cust = await prisma.customer.create({
    data: {
      code: `${TAG}-C`, name: `${TAG}研判客户有限公司`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "13800005678", ownerUserId: salesId,
      createdById: salesId, updatedById: salesId
    }
  });
  customerId = cust.id;
  const now = Date.now();
  const c = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-HT`, customerId, customerName: cust.name, title: `${TAG}-原件研判合同`, serviceType: "OTHER",
      signDate: new Date(now - 60 * 86_400_000), startDate: new Date(now - 60 * 86_400_000), endDate: new Date(now + 300 * 86_400_000),
      totalAmount: 80000, taxRate: 0.06, taxAmount: 4528.3, amountExcludingTax: 75471.7, paymentMethod: "BY_PHASE",
      status: "ACTIVE", ownerUserId: salesId, signerId: salesId, attachments: [] as unknown as Prisma.InputJsonValue,
      createdById: salesId, updatedById: salesId
    }
  });
  contractId = c.id;
  const att = await prisma.attachment.create({
    data: { uploadCompletedAt: new Date(), objectKey: `${TAG}/main.pdf`, bucket: "e2e-mock", originalName: `${TAG}-合同原件.pdf`, mimeType: "application/pdf",
      size: tinyPdf().length, uploadedById: salesId, contractId, isDeliverable: false
    }
  });
  attachmentId = att.id;
});
test.afterAll(async () => {
  await prisma.aiTask.deleteMany({ where: { entityId: contractId, kind: "CONTRACT_REVIEW" } }).catch(() => {});
  if (contractId) await prisma.contract.deleteMany({ where: { id: contractId } });
  if (attachmentId) await prisma.attachment.deleteMany({ where: { id: attachmentId } });
  if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
  await prisma.$disconnect();
});
async function login(page: Page) {
  const cookies = await loginCookiesOnce(page.context().browser()!, "sales");
  await page.context().addCookies(cookies);
}
test("合同详情：新研判面板按需生成、分段核查、按页证据预览与动作链接", async ({ page }) => {
  test.setTimeout(90_000);
  let generated = false;
  const quote = "合同含税总额人民币九万元整，签订后预付百分之三十款项，验收合格后支付尾款。";
  const result: ContractReviewResult = {
    taskId: "e2e-review-task",
    generatedAt: "2026-12-28T08:00:00.000Z",
    cachedInputs: { ocr: true, extraction: true },
    document: { attachmentId, originalName: `${TAG}-合同原件.pdf`, pageCount: 3 },
    model: "deepseek-v4-pro",
    summary: "原文核验金额与系统存在差异，请优先核对结算条款。",
    citedFacts: [{ key: "SYS_TOTAL_AMOUNT", label: "系统含税合同额", valueText: "¥80,000.00" }],
    keyTerms: {
      amountTax: [{ label: "原文金额", valueText: "¥90,000.00", evidence: { page: 2, quote } }],
      paymentSummary: { value: "预付30%，验收后付尾款", evidence: { page: 2, quote } },
      paymentMilestones: [{ label: "预付款", ratioOrAmountText: "30%", conditionText: "签订后", evidence: { page: 2, quote } }],
      obligations: [{ category: "ACCEPTANCE", label: "验收标准", quote, evidence: { page: 2, quote } }],
      renewal: { mode: "NO_CLAUSE_FOUND", modeLabel: "未发现明确续签条款", noticePeriodText: null, summary: "本次正文识别中未发现明确续签条款", evidence: null }
    },
    focusPoints: [{ title: "金额差异需核对", detail: "原文金额与系统总额不同，建议对照盖章原件。", evidence: { page: 2, quote } }],
    consistencyChecks: [{
      code: "TOTAL_AMOUNT_MISMATCH", severity: "WARNING", title: "原文含税总额与系统合同总额不一致",
      systemValueText: "¥80,000.00", documentValueText: "¥90,000.00", explanation: "请核对是否录入错误或存在补充协议。",
      evidence: [{ page: 2, quote }]
    }],
    drafts: [{
      kind: "PAYMENT", label: "客户回款沟通", text: "您好，请协助核对本合同结算金额并确认后续付款安排。",
      citedFacts: [{ key: "SYS_TOTAL_AMOUNT", label: "系统含税合同额", valueText: "¥80,000.00" }]
    }]
  };
  await page.route((url) => url.pathname.endsWith("/ai-review") && url.pathname.includes(contractId), (route) => {
    if (route.request().method() === "POST") {
      generated = true;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { taskId: "e2e-review-task", status: "PENDING", reused: false } }) });
    }
    const taskView = generated
      ? { id: "e2e-review-task", status: "SUCCEEDED", stage: "DONE", stale: false, createdAt: result.generatedAt, finishedAt: result.generatedAt, result, error: null, usageLogId: null }
      : null;
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        code: 0,
        data: {
          defaultAttachmentId: attachmentId, selectedAttachmentId: attachmentId,
          attachmentOptions: [{ id: attachmentId, name: `${TAG}-合同原件.pdf`, mimeType: "application/pdf", size: tinyPdf().length, isDeliverable: false, uploadedAt: result.generatedAt }],
          capabilities: { configured: true, enabled: { prefill: true, review: true, businessReport: true }, limits: { prefillPerHour: 30, reviewPerHour: 20 } },
          actions: { canCreateInvoice: true, canCreatePayment: true, canRenew: true, canEditContract: false },
          task: taskView
        }
      })
    });
  });
  await page.route((url) => url.pathname === "/api/ai/tasks/e2e-review-task", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({
      code: 0,
      data: { id: "e2e-review-task", kind: "CONTRACT_REVIEW", status: "SUCCEEDED", stage: "DONE", createdAt: result.generatedAt, finishedAt: result.generatedAt, result, error: null, usageLogId: null }
    })
  }));
  await page.route((url) => url.pathname === `/api/files/${attachmentId}/presign-download`, (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { url: "/e2e-review-preview.pdf" } })
  }));
  await page.route((url) => url.pathname === "/e2e-review-preview.pdf", (route) => route.fulfill({
    status: 200, contentType: "application/pdf", body: tinyPdf()
  }));
  await login(page);
  await page.goto(`/contracts/${contractId}`);
  await expect(page.getByRole("heading", { name: /合同研判/ })).toBeVisible({ timeout: 30000 });
  await expect(page.getByText("原文核验金额与系统存在差异", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "生成合同研判" }).click();
  await expect(page.getByText("原文核验金额与系统存在差异，请优先核对结算条款。", { exact: true })).toBeVisible({ timeout: 20000 });
  await page.getByText("金额差异需核对", { exact: true }).scrollIntoViewIfNeeded();
  const evidenceButton = page.getByRole("button", { name: "第 2 页", exact: true }).first();
  await evidenceButton.click();
  const modal = page.locator(".ant-modal").filter({ has: page.locator("iframe") }).last();
  await expect(modal.locator(".ant-tag", { hasText: "第 2 页" })).toBeVisible({ timeout: 15000 });
  await expect.poll(async () => modal.locator("iframe").getAttribute("src"), { timeout: 15000 }).toContain("#page=2");
  await modal.locator(".ant-modal-close").click();
  await page.locator(".ant-segmented-item", { hasText: "一致性核查" }).click();
  await expect(page.getByText("原文含税总额与系统合同总额不一致", { exact: true })).toBeVisible();
  await page.locator(".ant-segmented-item", { hasText: "沟通草稿" }).click();
  await expect(page.getByText("您好，请协助核对本合同结算金额并确认后续付款安排。", { exact: true })).toBeVisible();
  const payLink = page.locator(`a[href="/payments/new?contractId=${contractId}"]`);
  await expect(payLink).toBeVisible();
});
