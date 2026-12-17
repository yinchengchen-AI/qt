// 场景 12: 员工档案向导 + Anchor 详情 + 证书到期 cron
// 登录 → 用户列表 → 新建用户 → 两段式补档案 → 5 步向导 → 详情页 Anchor 验证 → cron 触发
import { test, expect } from "@playwright/test";
import { loginCookiesOnce } from "./_auth";
import { prisma } from "@/server/db/prisma";

const stamp = Date.now();
const employeeNo = `E2E${stamp.toString().slice(-6)}`;
const userName = `E2E档案${stamp.toString().slice(-4)}`;
const userEmail = `e2e-profile-${stamp}@qt.local`;
let generatedUserId = "";

function buildIdCard(projectName: string): string {
  const projectIndex = ["chromium", "ipad-portrait", "iphone-13"].indexOf(projectName);
  const sequence = String((stamp % 90) * 10 + Math.max(0, projectIndex)).padStart(3, "0");
  const base = `33010219900520${sequence}`;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const sum = [...base].reduce((total, digit, index) => total + Number(digit) * weights[index]!, 0);
  return `${base}${"10X98765432"[sum % 11]!}`;
}

test.describe("场景 12: 员工档案向导与详情", () => {
  test.afterAll(async () => {
    try {
      if (generatedUserId) {
        await prisma.$transaction([
          prisma.message.deleteMany({ where: { receiverUserId: generatedUserId } }),
          prisma.user.delete({ where: { id: generatedUserId } })
        ]);
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("admin 完整链路:登录 → 新建 → 5 步向导 → 详情 Anchor → cron", async ({ page }) => {
    generatedUserId = "";
    // 1. 使用已验证的测试 admin session
    const cookies = await loginCookiesOnce(page.context().browser()!, "admin");
    await page.context().addCookies(cookies);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/dashboard/);

    // 2. 新建用户
    const rolesResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/roles" && response.request().method() === "GET" && response.ok()
    );
    await page.goto("/admin/users/new");
    await rolesResponse;
    await expect(page.getByLabel("工号")).toBeVisible();

    // 监听控制台,便于调试提交失败原因
    page.on("console", (msg) => {
      if (msg.type() === "error") console.log("[PAGE ERROR]", msg.text());
    });
    page.on("pageerror", (err) => {
      console.log("[PAGE UNCAUGHT ERROR]", err.message, err.stack);
    });
    page.on("response", async (resp) => {
      if (resp.url().includes("/api/users") && resp.request().method() === "POST") {
        const body = await resp.text().catch(() => "");
        try {
          const parsed = JSON.parse(body) as { code?: number; data?: { id?: string } };
          if (parsed.code === 0 && parsed.data?.id) generatedUserId = parsed.data.id;
        } catch {
          // Non-JSON error responses leave generatedUserId empty.
        }
        console.log("[CREATE USER RESPONSE]", resp.status(), body.slice(0, 500));
      }
      if (resp.url().match(/\/api\/users\/[^/]+\/with-profile/) && resp.request().method() === "PATCH") {
        const body = await resp.text().catch(() => "");
        console.log("[PATCH PROFILE RESPONSE]", resp.status(), body.slice(0, 1000));
      }
      if (resp.url().match(/\/api\/users\/[^/]+(\/with-profile)?$/) && resp.request().method() === "GET") {
        const body = await resp.text().catch(() => "");
        console.log("[GET USER/PROFILE RESPONSE]", resp.status(), resp.url(), body.slice(0, 1000));
      }
    });

    await page.getByLabel("工号").fill(employeeNo);
    await page.getByLabel("姓名").fill(userName);
    await page.getByLabel("邮箱").fill(userEmail);

    // 等待角色选项加载后选择第一个
    await page.getByLabel("角色").click();
    await page.waitForTimeout(800);
    const firstRole = page.locator(".ant-select-item-option").first();
    await expect(firstRole).toBeVisible({ timeout: 5000 });
    await firstRole.click();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /保\s*存/ }).click();

    // 等待提交完成后的成功引导
    await expect(page.getByRole("button", { name: "知道了" })).toBeVisible();

    // 3. 两段式补档案引导
    await page.getByRole("button", { name: "知道了" }).click();

    await page.getByRole("button", { name: "现在补全档案" }).click();

    await expect(page).toHaveURL(new RegExp(`/admin/users/[^/]+/edit-profile`));
    await expect(page.getByText("基础").first()).toBeVisible({ timeout: 10000 });

    // 4. 5 步向导填写档案
    // Step 1: 基础
    await page.getByRole("combobox", { name: "性别" }).click();
    await page.locator(".ant-select-dropdown").last().locator(".ant-select-item-option", { hasText: "男" }).click();
    await page.getByLabel("身份证号").click(); // 关闭 select 下拉

    await page.getByLabel("生日").fill("1990-05-20");
    await page.getByLabel("生日").press("Enter");
    await page.getByLabel("身份证号").fill(buildIdCard(test.info().project.name));

    await page.getByRole("combobox", { name: "最高学历" }).click();
    await page.locator(".ant-select-dropdown").last().locator(".ant-select-item-option", { hasText: "本科" }).click();
    await page.getByLabel("详细地址").click(); // 关闭 select 下拉

    await page.getByLabel("入职日期").fill("2024-01-01");
    await page.getByLabel("入职日期").press("Enter");
    await page.getByLabel("详细地址").fill("杭州市西湖区 test 路 1 号");

    // 紧急联系人
    await page.getByRole("button", { name: "新增紧急联系人" }).click();
    await page.waitForTimeout(300);
    await page.getByLabel("姓名").last().fill("张联系人");
    await page.getByRole("combobox", { name: "关系" }).last().click();
    await page.locator(".ant-select-dropdown").last().locator(".ant-select-item-option", { hasText: "配偶" }).click();
    await page.getByLabel("电话").last().click(); // 关闭 select 下拉
    await page.getByLabel("电话").last().fill("13800138000");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    // 每步独立保存:Step 1 先单独保存(profile 字段 + 紧急联系人)
    await page.getByRole("button", { name: "保存本步" }).click();
    await expect(page.getByText("本步已保存").last()).toBeVisible({ timeout: 8000 });
    await page.getByText("下一步", { exact: true }).first().click();

    // Step 2: 岗位合同
    await page.getByLabel("岗位").fill("测试工程师");
    await page.getByLabel("职级").fill("P5");

    await page.getByLabel("用工类型").click();
    await page.locator(".ant-select-dropdown").last().locator(".ant-select-item-option", { hasText: "全职" }).click();
    await page.getByLabel("合同开始").click(); // 关闭 select 下拉

    await page.getByLabel("合同开始").fill("2024-01-01");
    await page.getByLabel("合同开始").press("Enter");
    await page.getByLabel("合同结束").fill("2027-01-01");
    await page.getByLabel("合同结束").press("Enter");

    await page.getByRole("button", { name: "下一步" }).click();

    // Step 3: 敏感(仅 ADMIN)
    await expect(page.getByText("本页仅管理员可见")).toBeVisible({ timeout: 5000 });
    await page.getByLabel("月薪(税前)").fill("15000");
    await page.getByLabel("银行卡号").fill("6222021234567890123");
    await page.getByLabel("开户行").fill("工商银行杭州支行");
    await page.getByLabel("社保账号").fill("3301001234");
    await page.getByLabel("公积金账号").fill("3301005678");

    await page.getByRole("button", { name: "下一步" }).click();

    // Step 4: 履历
    await page.getByRole("button", { name: "新增教育经历" }).click();
    await page.waitForTimeout(300);
    await page.getByLabel("学校").last().fill("浙江大学");
    await page.getByLabel("专业").last().fill("计算机");
    await page.getByLabel("学历").last().click();
    await page.locator(".ant-select-dropdown").last().locator(".ant-select-item-option", { hasText: "本科" }).click();
    await page.getByLabel("专业").last().click(); // 关闭 select 下拉

    await page.getByLabel(/入学/).last().fill("2012-09-01");
    await page.getByLabel(/入学/).last().press("Enter");
    await page.getByLabel(/毕业/).last().fill("2016-06-30");
    await page.getByLabel(/毕业/).last().press("Enter");

    await page.getByRole("button", { name: "新增技能" }).click();
    await page.waitForTimeout(300);
    await page.getByLabel("技能名").last().fill("Playwright");
    await page.getByLabel("熟练度").last().click();
    await page.locator(".ant-select-dropdown").last().locator(".ant-select-item-option", { hasText: "高级" }).click();
    await page.getByLabel("技能名").last().click(); // 关闭 select 下拉

    // 每步独立保存:Step 4 仅子表(履历),走后端子表单乐观锁分支;后续全量提交不应弹 409
    await page.getByRole("button", { name: "保存本步" }).click();
    await expect(page.getByText("本步已保存").last()).toBeVisible({ timeout: 8000 });
    await page.getByRole("button", { name: "下一步" }).click();

    // Step 5: 证书与附件
    await page.getByRole("button", { name: "新增证书" }).click();
    await page.waitForTimeout(300);
    await page.getByLabel("证书名").last().fill("PMP 项目管理");
    await page.getByLabel("编号").last().fill("PMP-2024-001");
    await page.getByLabel(/到期日/).last().fill("2030-12-31");
    await page.getByLabel(/到期日/).last().press("Enter");

    // 提交
    const submitBtn = page.getByRole("button", { name: /提\s*交/ });
    await expect(submitBtn).toBeVisible({ timeout: 5000 });
    await submitBtn.click();

    // 成功后跳到详情页(不能是 edit-profile 自身)
    await expect(page).toHaveURL(new RegExp(`/admin/users/[^/]+/?$`), { timeout: 15000 });

    // 5. 详情页 Anchor 与分组
    await expect(page.locator("#basic")).toContainText("基础");
    await expect(page.locator("#position")).toContainText("岗位与合同");
    await expect(page.locator("#sensitive")).toContainText("敏感信息");
    await expect(page.locator("#history")).toContainText("履历");
    await expect(page.locator("#certs")).toContainText("证书与附件");

    // 详情页右侧 Anchor 已删, 改用 scrollIntoView
    await page.locator("#certs").scrollIntoViewIfNeeded();
    await expect(page.locator("#certs")).toBeVisible();

    await expect(page.getByText(userName).first()).toBeVisible();
    await expect(page.getByText("测试工程师")).toBeVisible();
    await expect(page.getByText("P5", { exact: true })).toBeVisible();
    await expect(page.getByText("PMP 项目管理")).toBeVisible();
    await expect(page.getByText("Playwright")).toBeVisible();

    // 6. 证书到期 cron 任务可触发(不抛 500 即可)
    const cronResp = await page.request.post("/api/jobs/certificates/expire-check", {
      headers: { "x-cron-secret": process.env.CRON_SECRET ?? "test-secret" }
    });
    expect([200, 401]).toContain(cronResp.status());
  });
});
