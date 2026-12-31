import { expect, test, type Page } from "@playwright/test";
import { prisma } from "@/server/db/prisma";
import { loginCookiesOnce } from "./_auth";
const TAG = `E2E-AI-PRE-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
let salesId = "";
let customerId = "";
let customerName = "";
let serviceTypeCode = "OTHER";
let draftContractId = "";
let draftAttachmentId = "";
const attachmentIds: string[] = [];
let attCursor = 0;
function tinyPdf(): Buffer {
  return Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n", "ascii");
}
test.beforeAll(async ({ browser }) => {
  await loginCookiesOnce(browser, "sales");
  const sales = await prisma.user.findFirstOrThrow({ where: { employeeNo: "sales", deletedAt: null }, select: { id: true } });
  salesId = sales.id;
  const dict = await prisma.dictionary.findFirst({ where: { category: "SERVICE_TYPE", isActive: true }, orderBy: { sort: "asc" } });
  if (dict) serviceTypeCode = dict.code;
  const c = await prisma.customer.create({
    data: {
      code: `${TAG}-C`, name: `${TAG}智能预填客户有限公司`, customerType: "ENTERPRISE",
      province: "浙江省", city: "杭州市", contactPhone: "13800001234", ownerUserId: salesId,
      createdById: salesId, updatedById: salesId
    }
  });
  customerId = c.id;
  customerName = c.name;
  for (let i = 0; i < 12; i++) {
    const att = await prisma.attachment.create({
      data: { uploadCompletedAt: new Date(), objectKey: `${TAG}/${i}.pdf`, bucket: "e2e-mock", originalName: `${TAG}-合同-${i}.pdf`,
        mimeType: "application/pdf", size: tinyPdf().length, uploadedById: salesId
      }
    });
    attachmentIds.push(att.id);
  }
  const now = Date.now();
  const draft = await prisma.contract.create({
    data: {
      contractNo: `${TAG}-DRAFT`, customerId, customerName, title: `${TAG}-原草稿标题`, serviceType: serviceTypeCode,
      signDate: new Date(now - 10 * 86_400_000), startDate: new Date(now), endDate: new Date(now + 300 * 86_400_000),
      totalAmount: 12000, taxRate: 0.06, taxAmount: 679.25, amountExcludingTax: 11320.75, paymentMethod: "LUMP_SUM",
      status: "DRAFT", ownerUserId: salesId, signerId: salesId, attachments: [],
      createdById: salesId, updatedById: salesId
    }
  });
  draftContractId = draft.id;
  const da = await prisma.attachment.create({
    data: { uploadCompletedAt: new Date(), objectKey: `${TAG}/draft.pdf`, bucket: "e2e-mock", originalName: `${TAG}-draft.pdf`, mimeType: "application/pdf", size: tinyPdf().length, uploadedById: salesId, contractId: draft.id }
  });
  draftAttachmentId = da.id;
  await prisma.contract.update({
    where: { id: draft.id },
    data: { attachments: [{ id: da.id, name: da.originalName, mimeType: "application/pdf", size: da.size, uploadedBy: salesId, uploadedAt: da.uploadedAt.toISOString() }] }
  });
});
test.afterAll(async () => {
  const createdContracts = await prisma.contract.findMany({ where: { contractNo: { startsWith: TAG } }, select: { id: true } });
  const cids = createdContracts.map((c) => c.id);
  await prisma.attachment.deleteMany({ where: { OR: [{ id: { in: attachmentIds } }, ...(draftAttachmentId ? [{ id: draftAttachmentId }] : [])] } });
  if (cids.length) {
    await prisma.operationLog.deleteMany({ where: { entity: "Contract", entityId: { in: cids } } }).catch(() => {});
    await prisma.contractReviewLog.deleteMany({ where: { contractId: { in: cids } } }).catch(() => {});
    await prisma.contract.deleteMany({ where: { id: { in: cids } } });
  }
  await prisma.customer.deleteMany({ where: { id: customerId } });
  await prisma.aiTask.deleteMany({ where: { requestedById: salesId, kind: "CONTRACT_PREFILL", options: { path: ["e2e"], equals: true } } }).catch(() => {});
  await prisma.$disconnect();
});
async function login(page: Page) {
  const cookies = await loginCookiesOnce(page.context().browser()!, "sales");
  await page.context().addCookies(cookies);
}
async function mockUploadAndAi(page: Page, proposalMode: "CREATE" | "EDIT" = "CREATE") {
  const uploaded: Array<{ id: string; name: string }> = [];
  await page.route((url) => url.pathname === "/api/ai/capabilities", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ code: 0, data: { configured: true, enabled: { prefill: true, review: true, businessReport: true }, limits: { prefillPerHour: 30, reviewPerHour: 20 } } })
  }));
  await page.route((url) => url.pathname === "/api/files/presign-upload", (route) => {
    const id = attachmentIds[attCursor++ % attachmentIds.length]!;
    uploaded.push({ id, name: `ai-upload-${attCursor}.pdf` });
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ code: 0, data: { attachmentId: id, url: `/e2e-mock-upload/${id}`, objectKey: `${TAG}/${id}.pdf`, expiresAt: new Date(Date.now() + 60_000).toISOString() } })
    });
  });
  await page.route((url) => url.pathname.startsWith("/e2e-mock-upload/"), (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { ok: true } })
  }));
  await page.route((url) => /^\/api\/files\/[^/]+\/presign-download$/.test(url.pathname), (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ code: 0, data: { url: "/e2e-prefill-preview.pdf", originalName: "ai-contract.pdf" } })
  }));
  await page.route((url) => url.pathname === "/e2e-prefill-preview.pdf", (route) => route.fulfill({
    status: 200, contentType: "application/pdf", body: tinyPdf()
  }));
  await page.route((url) => url.pathname === "/api/contracts/ai-prefill", (route) => {
    const usedAtt = uploaded[uploaded.length - 1]?.id ?? attachmentIds[0]!;
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ code: 0, data: { taskId: `mock-task-${usedAtt}`, status: "PENDING", reused: false } })
    });
  });
  await page.route((url) => url.pathname.startsWith("/api/ai/tasks/mock-task-"), (route) => {
    const urlObj = new URL(route.request().url());
    const taskId = urlObj.pathname.split("/").pop()!;
    const attId = taskId.replace("mock-task-", "");
    const contractNo = `${TAG}-AI-${attCursor}-${Date.now()}`;
    const proposal = {
      taskId, attachmentId: attId, originalName: "ai-contract.pdf", mode: proposalMode, createdAt: new Date().toISOString(),
      pageCount: 2, cached: false, partyRoleWarning: null,
      customerCandidates: [{ id: customerId, name: customerName, code: `${TAG}-C`, matchReason: "统一社会信用代码完全一致" }],
      fields: [
        { name: "customerId", applicable: proposalMode === "CREATE", value: proposalMode === "CREATE" ? customerId : null, displayValue: customerName, evidence: { page: 1, quote: `甲方：${customerName}` }, source: "EXACT_CUSTOMER_NAME", warning: null },
        { name: "contractNo", applicable: true, value: contractNo, displayValue: contractNo, evidence: { page: 1, quote: `合同编号：${contractNo}` }, source: "DOCUMENT", warning: null },
        { name: "title", applicable: true, value: `${TAG}-AI识别标题`, displayValue: `${TAG}-AI识别标题`, evidence: { page: 1, quote: `${TAG}-AI识别标题` }, source: "DOCUMENT", warning: null },
        { name: "serviceType", applicable: true, value: serviceTypeCode, displayValue: "服务类型", evidence: { page: 1, quote: "服务内容：安全培训" }, source: "DICT_MAPPING", warning: null },
        { name: "signDate", applicable: true, value: "2026-03-01", displayValue: "2026-03-01", evidence: { page: 1, quote: "签订日期：2026年3月1日" }, source: "DOCUMENT", warning: null },
        { name: "startDate", applicable: true, value: "2026-03-02", displayValue: "2026-03-02", evidence: { page: 1, quote: "服务起期：2026年3月2日" }, source: "DOCUMENT", warning: null },
        { name: "endDate", applicable: true, value: "2027-03-01", displayValue: "2027-03-01", evidence: { page: 2, quote: "服务止期：2027年3月1日" }, source: "DOCUMENT", warning: null },
        { name: "totalAmount", applicable: true, value: 66000, displayValue: "¥66,000.00（含税）", evidence: { page: 2, quote: "合同含税总额 66,000 元" }, source: "DOCUMENT", warning: null },
        { name: "taxRate", applicable: true, value: 0.06, displayValue: "6%", evidence: { page: 2, quote: "税率 6%" }, source: "DOCUMENT", warning: null },
        { name: "paymentMethod", applicable: true, value: "BY_PHASE", displayValue: "按阶段", evidence: { page: 2, quote: "分两阶段付款" }, source: "PAYMENT_MAPPING", warning: null }
      ],
      referenceOnly: []
    };
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        code: 0,
        data: {
          id: taskId, kind: "CONTRACT_PREFILL", status: "SUCCEEDED", stage: "DONE",
          createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(), result: proposal, error: null, usageLogId: null
        }
      })
    });
  });
}
test("新建合同：AI 预填不覆盖手动已改标题、按页证据预览、保存后追踪字段不落库", async ({ page }) => {
  test.setTimeout(90_000);
  await mockUploadAndAi(page);
  await login(page);
  await page.goto("/contracts/new");
  const titleInput = page.getByRole("textbox", { name: /合同标题/ });
  await titleInput.waitFor({ state: "visible" });
  await titleInput.click();
  await titleInput.fill("");
  await titleInput.pressSequentially(`${TAG}-手工标题`, { delay: 5 });
  const fileInput = page.locator('input[type="file"]').first();
  await fileInput.setInputFiles({ name: "contract-upload.pdf", mimeType: "application/pdf", buffer: tinyPdf() });
  await expect(page.getByText("contract-upload.pdf", { exact: false }).first()).toBeVisible({ timeout: 15000 });
  await expect(titleInput).toHaveValue(`${TAG}-手工标题`);
  await page.getByRole("button", { name: "从附件识别预填" }).click();
  await expect(page.getByRole("dialog").getByText("从合同原件识别预填", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "识别并生成建议" }).click();
  await expect(page.getByText("¥66,000.00（含税）", { exact: true }).first()).toBeVisible({ timeout: 20000 });
  const pageBtn = page.getByRole("button", { name: "第 2 页", exact: true }).first();
  await pageBtn.scrollIntoViewIfNeeded();
  await pageBtn.click();
  const previewDialog = page.locator(".ant-modal").filter({ has: page.locator("iframe") }).last();
  await expect(previewDialog.getByText("第 2 页", { exact: true })).toBeVisible({ timeout: 15000 });
  await previewDialog.locator(".ant-modal-close").click();
  await page.getByRole("button", { name: /应用所选（\d+）项/ }).click();
  await expect(page.getByRole("textbox", { name: /合同标题/ })).toHaveValue(`${TAG}-手工标题`);
  const totalInput = page.getByLabel("合同总额（含税）", { exact: true });
  await expect(totalInput).toHaveValue(/66,?000/);
  await page.getByRole("button", { name: "保存合同" }).click();
  await page.waitForURL((url) => /^\/contracts\/[^/]+$/.test(url.pathname) && url.pathname !== "/contracts/new", { timeout: 30000 });
  const createdId = new URL(page.url()).pathname.split("/").pop()!;
  const saved = await page.request.get(`/api/contracts/${createdId}`);
  const body = await saved.json();
  expect(saved.status()).toBe(200);
  expect(body.data.title).toBe(`${TAG}-手工标题`);
  expect(Number(body.data.totalAmount)).toBe(66000);
  expect(body.data.customerId).toBe(customerId);
  expect(body.data.aiProposalTaskId).toBeUndefined();
});
test("编辑合同：AI 预填默认不勾选覆盖项，关闭预览不改原表单值", async ({ page }) => {
  await mockUploadAndAi(page, "EDIT");
  await login(page);
  await page.goto(`/contracts/${draftContractId}/edit`);
  const titleInput = page.getByRole("textbox", { name: /合同标题/ });
  await expect(titleInput).toHaveValue(`${TAG}-原草稿标题`, { timeout: 20000 });
  await page.getByRole("button", { name: "从附件识别预填" }).click();
  await page.getByRole("button", { name: "识别并生成建议" }).click();
  await expect(page.getByText("¥66,000.00（含税）", { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole("button", { name: "应用所选（0）项" })).toBeDisabled();
  await page.getByRole("button", { name: /关\s*闭/ }).click();
  await expect(titleInput).toHaveValue(`${TAG}-原草稿标题`);
});
