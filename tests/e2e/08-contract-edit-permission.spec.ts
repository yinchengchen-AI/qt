// 合同管理 - 编辑权限 E2E
//
// 覆盖:
//   1) admin 创建的 ACTIVE 合同,详情页显示"编辑"按钮
//   2) SALES(非 admin)打开同一合同的编辑页,应看到"不可编辑"提示
//
// 跑法: npm run dev:setup 起来后, npm run test:e2e -- 08-contract-edit-permission
import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
import { loginCookiesOnce } from "./_auth";
import { prisma } from "@/server/db/prisma";

const stamp = Date.now();
const contractNo = `E2E-EDIT-PERM-${stamp}`;
let createdCustomerId = "";
const createdContractIds: string[] = [];

async function ensureLoggedIn(page: Page, employeeNo: string) {
  const cookies = await loginCookiesOnce(page.context().browser()!, employeeNo);
  await page.context().addCookies(cookies);
}

async function getSessionCookie(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  const found = cookies.find((c) => c.name === "next-auth.session-token" || c.name === "__Secure-next-auth.session-token");
  if (!found) throw new Error("未找到 next-auth session cookie; 请先 ensureLoggedIn");
  return `${found.name}=${found.value}`;
}

async function createAndPublishContract(request: APIRequestContext, adminCookie: string) {
  const meRes = await request.get("/api/auth/me", { headers: { cookie: adminCookie } });
  const meJson = await meRes.json();
  const adminId = meJson?.data?.user?.id ?? meJson?.data?.id;
  expect(adminId, "应能取得 admin id").toBeTruthy();
  const custRes = await request.post("/api/customers", {
    headers: { cookie: adminCookie, "content-type": "application/json" },
    data: {
      name: `E2E编辑权限测试客户-${stamp}`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800009999"
    }
  });
  const custJson = await custRes.json();
  expect(custJson.code, `POST /api/customers: ${JSON.stringify(custJson)}`).toBe(0);
  const customerId = (custJson.data?.id ?? custJson.data?.customer?.id) as string;
  createdCustomerId = customerId;

  const contractRes = await request.post("/api/contracts", {
    headers: { cookie: adminCookie, "content-type": "application/json" },
    data: {
      contractNo,
      customerId,
      ownerUserId: adminId,
      title: `E2E编辑权限测试合同-${stamp}`,
      serviceType: "OTHER",
      signDate: "2026-06-01T00:00:00.000Z",
      startDate: "2026-06-01T00:00:00.000Z",
      endDate: "2026-12-31T00:00:00.000Z",
      totalAmount: 10000,
      taxRate: 0.06,
      paymentMethod: "LUMP_SUM",
      attachments: []
    }
  });
  const contractJson = await contractRes.json();
  expect(contractJson.code, `POST /api/contracts body: ${JSON.stringify(contractJson)}`).toBe(0);
  const contractId = contractJson.data.id as string;
  createdContractIds.push(contractId);

  // 正常发布要求 checkPublishable (含附件 ≥1); 本用例专测编辑权限而非发布门槛,
  // 用 ADMIN 强制发布跳过完整性校验 (仍要求 DRAFT)
  const publishRes = await request.post(`/api/contracts/${contractId}/publish`, {
    headers: { cookie: adminCookie, "content-type": "application/json" },
    data: { force: true, reason: "E2E 链路准备: 强制发布测试合同" }
  });
  const publishJson = await publishRes.json();
  expect(publishJson.code, `publish contract: ${JSON.stringify(publishJson)}`).toBe(0);

  return contractId;
}

test.describe.serial("08 - 合同编辑权限", () => {
  let testContractId = "";

  test.afterAll(async () => {
    const ids = Array.from(new Set([...createdContractIds, ...(testContractId ? [testContractId] : [])]));
    if (ids.length) {
      await prisma.operationLog.deleteMany({ where: { entity: "Contract", entityId: { in: ids } } }).catch(() => {});
      await prisma.contractReviewLog.deleteMany({ where: { contractId: { in: ids } } }).catch(() => {});
      await prisma.contract.deleteMany({ where: { id: { in: ids } } });
    }
    if (createdCustomerId) await prisma.customer.deleteMany({ where: { id: createdCustomerId } });
    await prisma.$disconnect();
  });

  test("08.0 admin 创建并发布合同", async ({ page, request }) => {
    await ensureLoggedIn(page, "admin");
    const cookie = await getSessionCookie(page);
    testContractId = await createAndPublishContract(request, cookie);
    expect(testContractId).toBeTruthy();
  });

  test("08.1 admin 详情页显示编辑按钮", async ({ page }) => {
    await ensureLoggedIn(page, "admin");
    await page.goto(`/contracts/${testContractId}`);
    await expect(page.getByRole("button", { name: /编\s*辑/ })).toBeVisible({ timeout: 10000 });
  });

  test("08.2 SALES 打开编辑页看到不可编辑提示", async ({ page }) => {
    await ensureLoggedIn(page, "sales");
    await page.goto(`/contracts/${testContractId}/edit`);
    // 非负责人 SALES 打开他人合同时展示无权编辑提示
    await expect(page.getByText("无权编辑他人合同, 仅合同负责人或管理员可编辑。", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("button", { name: "保存修改" })).not.toBeVisible();
  });
});
