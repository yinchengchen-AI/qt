import { test, expect } from "@playwright/test";
import bcrypt from "bcrypt";
import { prisma } from "@/server/db/prisma";
import { loginCookiesOnce } from "./_auth";

const TAG = `E2E-MSG-${Date.now().toString(36)}`;
const SALES_NO = `${TAG}S`;
const OPS_NO = `${TAG}O`;

let salesUserId = "";
let opsUserId = "";
let customerId = "";
const initialUnread = 23;
const initialRead = 4;

async function loginAs(page: import("@playwright/test").Page, employeeNo: string) {
  const cookies = await loginCookiesOnce(page.context().browser()!, employeeNo);
  await page.context().addCookies(cookies);
}

test.describe.serial("场景 29: 通知中心重构", () => {
  test.beforeAll(async () => {
    const roles = await prisma.role.findMany({
      where: { code: { in: ["SALES", "OPS"] } },
      select: { id: true, code: true }
    });
    const salesRole = roles.find((r) => r.code === "SALES");
    const opsRole = roles.find((r) => r.code === "OPS");
    if (!salesRole || !opsRole) throw new Error("SALES / OPS role missing; run npm run seed first");

    const passwordHash = bcrypt.hashSync("e2e-msg-only-pass", 4);
    const sales = await prisma.user.create({
      data: {
        employeeNo: SALES_NO,
        name: "通知中心测试业务",
        email: `${SALES_NO.toLowerCase()}@e2e.local`,
        passwordHash,
        roleId: salesRole.id
      }
    });
    const ops = await prisma.user.create({
      data: {
        employeeNo: OPS_NO,
        name: "通知中心测试行政",
        email: `${OPS_NO.toLowerCase()}@e2e.local`,
        passwordHash,
        roleId: opsRole.id
      }
    });
    salesUserId = sales.id;
    opsUserId = ops.id;

    const customer = await prisma.customer.create({
      data: {
        code: `${TAG}-C`,
        name: `${TAG}-客户`,
        customerType: "ENTERPRISE",
        province: "浙江省",
        city: "杭州市",
        contactPhone: "13800009999",
        ownerUserId: salesUserId,
        createdById: salesUserId,
        updatedById: salesUserId
      }
    });
    customerId = customer.id;

    const baseTime = Date.now() - 60_000;
    await prisma.message.createMany({
      data: Array.from({ length: initialUnread + initialRead }, (_, i) => ({
        receiverUserId: salesUserId,
        type: i % 2 === 0 ? "CONTRACT_EXPIRING" : "PAYMENT_RECEIVED",
        title: `${TAG}-M${String(i + 1).padStart(2, "0")}`,
        content: `第 ${i + 1} 条测试消息，验证分页、实时去重与乐观已读状态同步。`,
        link: i < initialUnread + initialRead - 2 ? { kind: "customer", id: customerId } : undefined,
        entityKey: `${TAG}-entity-${i}`,
        createdAt: new Date(baseTime - i * 10_000),
        readAt: i < initialUnread ? null : new Date(baseTime - i * 10_000)
      }))
    });
  });

  test.afterAll(async () => {
    const userIds = [salesUserId, opsUserId].filter(Boolean);
    if (userIds.length === 0) return;
    await prisma.message.deleteMany({ where: { receiverUserId: { in: userIds } } });
    const anns = await prisma.announcement.findMany({
      where: { OR: [{ publishUserId: { in: userIds } }, { title: { startsWith: TAG } }] },
      select: { id: true }
    });
    const annIds = anns.map((a) => a.id);
    if (annIds.length > 0) {
      await prisma.announcementRead.deleteMany({ where: { announcementId: { in: annIds } } });
      await prisma.announcement.deleteMany({ where: { id: { in: annIds } } });
    }
    if (customerId) await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  test("29.1 四个页签、URL 深链与浏览器前进后退、旧参数回退与无横向溢出", async ({ page }) => {
    test.setTimeout(90_000);
    await loginAs(page, SALES_NO);
    const firstMessagesFetch = page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/messages" && r.request().method() === "GET" && r.ok()
    );
    await page.goto("/messages");
    await firstMessagesFetch;
    await expect(page).toHaveURL(/\/messages$/);
    await expect(page.getByRole("heading", { name: "通知中心", exact: true })).toBeVisible();
    await expect(page.getByTestId("message-list")).toBeVisible();
    await expect(page.getByRole("tab", { name: "全部", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: /^未读/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: "已读", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "公告", exact: true })).toBeVisible();
    for (const gone of ["归档", "回收站"]) {
      await expect(page.getByRole("tab", { name: gone, exact: true })).toHaveCount(0);
    }
    for (const gone of ["订阅", "清空已读"]) {
      await expect(page.getByRole("button", { name: gone, exact: true })).toHaveCount(0);
    }

    await page.getByRole("tab", { name: /^未读/ }).click();
    await expect(page).toHaveURL(/\/messages\?tab=unread$/);
    await expect(page.getByRole("tab", { name: /^未读/ })).toHaveAttribute("aria-selected", "true");
    await page.reload();
    await expect(page.getByRole("tab", { name: /^未读/ })).toHaveAttribute("aria-selected", "true");
    // SPA pushState 历史页的 goBack 是 popstate 而非整页导航, 等待 reload 后水合与监听器就绪 (SSE 使 networkidle 不可用)。
    await page.waitForTimeout(800);

    await page.goBack({ waitUntil: "commit" });
    await expect(page).toHaveURL(/\/messages$/);
    await expect(page.getByRole("tab", { name: "全部", exact: true })).toHaveAttribute("aria-selected", "true");

    await page.goto("/messages?tab=archive");
    await expect(page.getByRole("tab", { name: "全部", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.goto("/messages?tab=read");
    await expect(page.getByRole("tab", { name: "已读", exact: true })).toHaveAttribute("aria-selected", "true");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("29.2 未读筛选与单条已读立即同步页签/铃铛红点并落库", async ({ page }) => {
    test.setTimeout(90_000);
    await loginAs(page, SALES_NO);
    await page.goto("/messages?tab=unread");
    const unreadTab = page.getByRole("tab", { name: /^未读/ });
    await expect(unreadTab).toHaveAttribute("aria-selected", "true");
    await expect(unreadTab).toContainText(String(initialUnread));

    const list = page.getByTestId("message-list");
    const first = list.locator("article").first();
    await expect(first).toBeVisible();
    const id = await first.getAttribute("data-message-id");
    expect(id).toBeTruthy();

    await first.getByRole("button", { name: "标记已读", exact: true }).click();
    await expect(unreadTab).toContainText(String(initialUnread - 1));
    await expect(list.locator(`article[data-message-id="${id}"]`)).toHaveCount(0);
    await expect
      .poll(async () => (await prisma.message.findUnique({ where: { id: id! }, select: { readAt: true } }))?.readAt)
      .not.toBeNull();
    await expect(page.locator("header .ant-badge").first()).toContainText(String(initialUnread - 1));

    const next = list.locator("article").first();
    const nextId = await next.getAttribute("data-message-id");
    const link = next.locator('a[href^="/customers/"]').first();
    await link.click();
    await page.waitForURL(new RegExp(`/customers/${customerId}`), { timeout: 20_000 });
    await expect
      .poll(async () => (await prisma.message.findUnique({ where: { id: nextId! }, select: { readAt: true } }))?.readAt)
      .not.toBeNull();

    // 绕过 bus.emit 直接落库: 不发 message:new, 由 SSE kick 兜底触发列表无刷新重拉 (事务内 emit 同路径)。
    await page.goto("/messages");
    await expect(page.locator(`article[aria-label="${TAG}-M01"]`)).toBeVisible();
    const liveTitle = `${TAG}-SSE兜底实时消息`;
    await prisma.message.create({
      data: {
        receiverUserId: salesUserId,
        type: "PAYMENT_RECEIVED",
        title: liveTitle,
        content: "验证 SSE kick 驱动列表无刷新出现新消息。",
        link: { kind: "customer", id: customerId },
        entityKey: `${TAG}-live-sse`
      }
    });
    await expect(page.locator(`article[aria-label="${liveTitle}"]`)).toBeVisible({ timeout: 12_000 });
  });

  test("29.3 顶部抽屉 cursor 加载更多、全部已读同步与查看全部跳转", async ({ page }) => {
    test.setTimeout(90_000);
    await loginAs(page, SALES_NO);
    const beforeTotal = await prisma.message.count({ where: { receiverUserId: salesUserId, deletedAt: null } });
    const beforeUnread = await prisma.message.count({
      where: { receiverUserId: salesUserId, deletedAt: null, readAt: null }
    });
    expect(beforeTotal).toBeGreaterThan(20);

    const dashSummary = page.waitForResponse((r) => r.url().includes("/api/dashboard/summary") && r.ok());
    // 等首个客户端 SWR 请求完成, 确保铃铛按钮已完成水合再点击 (避免 SSR HTML 早点击被吞)。
    await page.goto("/dashboard");
    await dashSummary;
    await page.getByRole("button", { name: "消息", exact: true }).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByRole("link", { name: "查看全部消息 →" })).toBeVisible();
    const drawerItems = drawer.locator('[data-testid="notification-drawer-list"] article');
    await expect(drawerItems).toHaveCount(20, { timeout: 15_000 });

    await drawer.getByRole("button", { name: "加载更多", exact: true }).click();
    await expect(drawerItems).toHaveCount(beforeTotal);

    const markAllBtn = drawer.getByRole("button", { name: "全部标记已读", exact: true });
    if (beforeUnread > 0) await expect(markAllBtn).toBeEnabled();
    else await expect(markAllBtn).toBeDisabled();
    if (beforeUnread > 0) {
      await markAllBtn.click();
      await expect(markAllBtn).toBeDisabled();
      await expect
        .poll(async () =>
          prisma.message.count({ where: { receiverUserId: salesUserId, deletedAt: null, readAt: null } })
        )
        .toBe(0);
    }

    await drawer.getByRole("link", { name: "查看全部消息 →" }).click();
    await expect(page).toHaveURL(/\/messages$/);
    await expect(drawer).not.toBeVisible();
  });

  test("29.4 公告发布/阅读回执/单边生效期回填/已读名单/搜索删除与 OPS 归属权限", async ({ page }) => {
    test.setTimeout(120_000);
    await loginAs(page, OPS_NO);
    await page.goto("/messages?tab=announcements");
    await expect(page.getByRole("tab", { name: "公告", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "发布公告", exact: true }).click();

    const createDialog = page.getByRole("dialog", { name: "发布公告" });
    await expect(createDialog).toBeVisible();
    const createdTitle = `${TAG}-春节值守安排`;
    await createDialog.locator("#title").fill(createdTitle);
    await createDialog.locator("#content").fill("春节期间值班与安全巡检安排，请各位同事知悉。");
    await createDialog.getByRole("button", { name: "发布", exact: true }).click();
    await expect(createDialog).not.toBeVisible();

    const search = page.getByRole("textbox", { name: "搜索公告标题或内容" });
    await search.fill(createdTitle);
    const card = page.locator("article", { hasText: createdTitle });
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("img", { name: "未读" })).toBeVisible();

    const detailHref = await card.locator('a[href^="/announcements/"]').first().getAttribute("href");
    expect(detailHref).toBeTruthy();
    const announcementId = detailHref!.split("/").pop()!;
    const readPosted = page.waitForResponse(
      (r) => r.url().includes(`/api/announcements/${announcementId}/read`) && r.request().method() === "POST" && r.ok()
    );
    await card.getByRole("link", { name: createdTitle, exact: true }).click();
    await readPosted;
    await expect(page).toHaveURL(new RegExp(`${detailHref}$`));
    await page.getByRole("button", { name: "返回公告列表", exact: true }).click();
    await expect(page).toHaveURL(/\/messages\?tab=announcements$/);

    await page.getByRole("textbox", { name: "搜索公告标题或内容" }).fill(createdTitle);
    const readCard = page.locator("article", { hasText: createdTitle });
    await expect(readCard).toHaveCount(1);
    await expect(readCard.getByRole("img", { name: "未读" })).toHaveCount(0);

    const singleTitle = `${TAG}-仅起期公告`;
    await prisma.announcement.create({
      data: {
        title: singleTitle,
        content: "验证仅有生效起期、无止期时编辑回填与提交。",
        publishUserId: opsUserId,
        effectiveFrom: new Date(Date.now() - 7 * 86_400_000),
        effectiveTo: null,
        targetRoles: []
      }
    });
    await page.getByRole("textbox", { name: "搜索公告标题或内容" }).fill(singleTitle);
    const singleCard = page.locator("article", { hasText: singleTitle });
    await expect(singleCard).toHaveCount(1);
    await singleCard.getByRole("button", { name: "编辑公告", exact: true }).click();
    const editDialog = page.getByRole("dialog", { name: "编辑公告" });
    await expect(editDialog).toBeVisible();
    const rangeInputs = editDialog.locator(".ant-picker input");
    await expect(rangeInputs).toHaveCount(2);
    await expect(rangeInputs.nth(0)).toHaveValue(/\d{4}-\d{2}-\d{2}/);
    await expect(rangeInputs.nth(1)).toHaveValue("");
    await editDialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(editDialog).not.toBeVisible();

    await singleCard.getByRole("button", { name: /已读 \d+\/\d+ 人/ }).click();
    const readsDialog = page.getByRole("dialog", { name: /已读名单/ });
    await expect(readsDialog).toBeVisible();
    await expect(readsDialog.getByText(/应读 \d+ 人，已读 \d+ 人，未读 \d+ 人/)).toBeVisible();
    await readsDialog.locator(".ant-modal-close").click();
    await expect(readsDialog).not.toBeVisible();

    await singleCard.getByRole("button", { name: "删除", exact: true }).click();
    const confirmDialog = page.getByRole("dialog", { name: "确认删除公告？" });
    await confirmDialog.getByRole("button", { name: "删除", exact: true }).click();
    await expect(page.locator("article", { hasText: singleTitle })).toHaveCount(0);

    // OPS 对其他发布人的公告不露出改/删按钮
    const admin = await prisma.user.findFirst({
      where: { role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null },
      select: { id: true }
    });
    if (admin) {
      const otherTitle = `${TAG}-管理员发布`;
      await prisma.announcement.create({
        data: { title: otherTitle, content: "归属隔离测试", publishUserId: admin.id, targetRoles: [] }
      });
      await page.getByRole("textbox", { name: "搜索公告标题或内容" }).fill(otherTitle);
      const otherCard = page.locator("article", { hasText: otherTitle });
      await expect(otherCard).toHaveCount(1);
      await expect(otherCard.getByRole("button", { name: "编辑公告", exact: true })).toHaveCount(0);
      await expect(otherCard.getByRole("button", { name: "删除", exact: true })).toHaveCount(0);
      await expect(otherCard.getByRole("button", { name: /已读 \d+\/\d+ 人/ })).toBeVisible();
    }
  });
});
