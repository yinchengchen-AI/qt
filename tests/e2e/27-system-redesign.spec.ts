import { test, expect, type Locator, type Page } from '@playwright/test';
import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/prisma';
import { loginCookiesOnce } from './_auth';

const SYSTEM_MENU_NAMES = [
  '系统概览',
  '字典与参数',
  '审计日志',
  '回收与归档',
  'AI 用量与任务'
] as const;

const SMOKE_PAGES = [
  { path: '/admin/system', title: '系统概览' },
  { path: '/admin/dictionaries', title: '字典与参数' },
  { path: '/admin/operation-logs?tab=security', title: '审计日志', tab: '安全审计' },
  { path: '/admin/operation-logs?tab=retention', title: '审计日志', tab: '留存治理' },
  { path: '/admin/trash?tab=business', title: '回收与归档', tab: '业务回收站' },
  { path: '/admin/ai-usage?tab=overview', title: 'AI 用量与任务', tab: '用量看板' },
  { path: '/admin/ai-usage?tab=tasks', title: 'AI 用量与任务', tab: '任务队列' }
] as const;

async function loginAs(page: Page, employeeNo: string): Promise<void> {
  const cookies = await loginCookiesOnce(page.context().browser()!, employeeNo);
  await page.context().clearCookies();
  await page.context().addCookies(cookies);
}

async function dismissReleasePopup(page: Page): Promise<void> {
  const btn = page.getByRole('button', { name: '已了解' });
  try {
    await btn.waitFor({ state: 'visible', timeout: 2500 });
    await btn.click();
    await btn.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
  } catch {
    const fallback = page.locator('.ant-modal:visible .ant-modal-footer .ant-btn-primary').first();
    if (await fallback.isVisible().catch(() => false)) {
      await fallback.click().catch(() => {});
      await fallback.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    }
  }
  await expect(page.locator('.ant-modal:visible')).toHaveCount(0, { timeout: 5000 });
}

async function ensureSubmenuOpen(titleLocator: Locator): Promise<void> {
  const li = titleLocator.locator('xpath=..');
  await expect(async () => {
    const cls = (await li.getAttribute('class')) ?? '';
    if (!cls.includes('ant-menu-submenu-open')) {
      await titleLocator.click();
    }
    await expect(li).toHaveClass(/ant-menu-submenu-open/, { timeout: 2000 });
  }).toPass({ timeout: 10_000 });
}

async function openMenuScope(page: Page): Promise<Locator> {
  await dismissReleasePopup(page);
  if ((page.viewportSize()?.width ?? 1280) < 768) {
    await page.getByRole('button', { name: '打开导航' }).click();
    const drawer = page.locator('.qt-nav-drawer');
    await expect(drawer.locator('.ant-menu')).toBeVisible();
    return drawer;
  }
  const sider = page.locator('.ant-layout-sider');
  await expect(sider.locator('.ant-menu')).toBeVisible();
  return sider;
}

async function assertSystemMenu(scope: Locator): Promise<void> {
  const sysTitle = scope.locator('.ant-menu-submenu-title').filter({ hasText: '系统' }).first();
  await expect(sysTitle).toBeVisible();
  await ensureSubmenuOpen(sysTitle);
  const sysLi = sysTitle.locator('xpath=..');

  for (const name of SYSTEM_MENU_NAMES) {
    await expect(sysLi.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(sysLi.locator('.ant-menu-item a')).toHaveText([...SYSTEM_MENU_NAMES]);
  await expect(sysLi.getByText('消息归档', { exact: true })).toHaveCount(0);
}

async function fetchUnreadReleases(page: Page): Promise<number> {
  const res = await page.request.get('/api/app-releases/latest');
  expect(res.status()).toBe(200);
  const json = (await res.json()) as {
    data?: { totalPublished?: number; totalRead?: number };
  };
  return Math.max(0, (json.data?.totalPublished ?? 0) - (json.data?.totalRead ?? 0));
}

test.describe('系统菜单与更新日志入口', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(async ({ page }) => {
    page.setDefaultNavigationTimeout(60_000);
    page.setDefaultTimeout(30_000);
  });

  test('【系统】菜单结构、头像下拉更新日志与路由跳转', async ({ page }) => {
    test.setTimeout(120_000);
    await loginAs(page, 'admin');
    await page.goto('/dashboard');
    await dismissReleasePopup(page);

    const menuScope = await openMenuScope(page);
    await assertSystemMenu(menuScope);

    await page.goto('/admin');
    await dismissReleasePopup(page);
    await expect(page).toHaveURL(/\/admin\/system/);
    await expect(page.locator('body')).toContainText('系统概览');

    await dismissReleasePopup(page);
    const avatarTrigger = page
      .locator('header .ant-dropdown-trigger')
      .filter({ has: page.locator('.ant-avatar') })
      .first();
    await expect(avatarTrigger).toBeVisible();
    await avatarTrigger.click();

    const releaseItem = page
      .locator('.ant-dropdown-menu:visible .ant-dropdown-menu-item')
      .filter({ hasText: '更新日志' })
      .first();
    await expect(releaseItem).toBeVisible();
    await releaseItem.click();
    await expect(page).toHaveURL(/\/releases/);
    await dismissReleasePopup(page);
    await expect(page.getByRole('heading', { name: '更新日志', exact: true }).first()).toBeVisible();
    await expect(page.locator('body')).not.toContainText('系统管理');

    const markAllBtn = page.getByRole('button', { name: '全部标为已读' });
    await expect(markAllBtn).toBeVisible();
    const unreadHint = page.getByText(/你有 \d+ 条未读更新/);
    const initialUnread = await fetchUnreadReleases(page);
    if (initialUnread > 0) {
      await expect(unreadHint).toBeVisible({ timeout: 15_000 });
      await expect(markAllBtn).toBeEnabled();
      await markAllBtn.click();
      await expect(markAllBtn).toBeDisabled({ timeout: 15_000 });
    } else {
      await expect(markAllBtn).toBeDisabled();
    }
    await expect(unreadHint).toHaveCount(0);
    expect(await fetchUnreadReleases(page)).toBe(0);

    await page.reload();
    await dismissReleasePopup(page);
    await expect(markAllBtn).toBeDisabled({ timeout: 15_000 });
    await expect(unreadHint).toHaveCount(0);
    expect(await fetchUnreadReleases(page)).toBe(0);

    await page.goto('/admin/messages');
    await dismissReleasePopup(page);
    await expect(page).toHaveURL(/\/admin\/trash\?tab=archive$/);
    const archiveTab = page.getByRole('tab', { name: '消息归档', exact: true });
    await expect(archiveTab).toBeVisible();
    await expect(archiveTab).toHaveAttribute('aria-selected', 'true');
  });
});

test.describe('非管理员系统菜单与 AI_USAGE 授权', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(async ({ page }) => {
    page.setDefaultNavigationTimeout(60_000);
    page.setDefaultTimeout(30_000);
  });

  test('非管理员默认看不到【系统】，授权 AI_USAGE.READ 后只见对应菜单', async ({ page }) => {
    test.setTimeout(120_000);
    const role = await prisma.role.findUnique({ where: { code: 'SALES' } });
    expect(role, 'dev 库应存在 SALES 角色').not.toBeNull();
    const originalPerms = role!.permissions;
    const isDesktop = (page.viewportSize()?.width ?? 1280) >= 768;

    try {
      await loginAs(page, 'sales');
      const beforeRes = await page.request.get('/api/admin/ai-usage');
      expect(beforeRes.status()).toBe(403);

      await page.goto('/dashboard');
      await dismissReleasePopup(page);
      if (isDesktop) {
        const sider = page.locator('.ant-layout-sider');
        await expect(sider.getByRole('link', { name: '工作台', exact: true })).toBeVisible();
        for (const name of SYSTEM_MENU_NAMES) {
          await expect(sider.getByRole('link', { name, exact: true })).toHaveCount(0);
        }
      } else {
        await page.goto('/admin/ai-usage');
        await dismissReleasePopup(page);
        await expect(page.locator('body')).toContainText(
          '当前账号没有查看 AI 用量与任务的权限',
          { timeout: 30_000 }
        );
        await expect(page.getByRole('tab', { name: '用量看板', exact: true })).toHaveCount(0);
      }

      const currentPerms = Array.isArray(originalPerms) ? originalPerms : [];
      const nextPerms = [
        ...currentPerms.filter(
          (p) => (p as { resource?: string } | null)?.resource !== 'AI_USAGE'
        ),
        { resource: 'AI_USAGE', actions: ['READ'] }
      ];
      await prisma.role.update({
        where: { code: 'SALES' },
        data: { permissions: nextPerms as Prisma.InputJsonValue }
      });
      await page.waitForTimeout(2300);

      await loginAs(page, 'sales');
      await page.goto('/admin/ai-usage');
      await dismissReleasePopup(page);
      const overviewTab = page.getByRole('tab', { name: '用量看板', exact: true });
      await expect(overviewTab).toBeVisible({ timeout: 45_000 });
      await expect(overviewTab).toHaveAttribute('aria-selected', 'true');

      const afterRes = await page.request.get('/api/admin/ai-usage');
      expect(afterRes.status()).toBe(200);

      if (isDesktop) {
        const sider = page.locator('.ant-layout-sider');
        await expect(sider.getByRole('link', { name: '工作台', exact: true })).toBeVisible();
        const aiLink = sider.getByRole('link', { name: 'AI 用量与任务', exact: true });
        if (!(await aiLink.isVisible())) {
          const sysTitle = sider
            .locator('.ant-menu-submenu-title')
            .filter({ hasText: '系统' })
            .first();
          await ensureSubmenuOpen(sysTitle);
        }
        await expect(aiLink).toBeVisible();
        for (const name of SYSTEM_MENU_NAMES.filter((n) => n !== 'AI 用量与任务')) {
          await expect(sider.getByRole('link', { name, exact: true })).toHaveCount(0);
        }
        const sysTitle = sider.locator('.ant-menu-submenu-title').filter({ hasText: '系统' }).first();
        const sysLi = sysTitle.locator('xpath=..');
        await expect(sysLi.locator('.ant-menu-item a')).toHaveText(['AI 用量与任务']);
      }

      const trashRes = await page.request.get('/api/admin/trash');
      expect(trashRes.status()).toBe(403);
    } finally {
      await prisma.role.update({
        where: { code: 'SALES' },
        data: { permissions: originalPerms as Prisma.InputJsonValue }
      });
      await page.waitForTimeout(2300).catch(() => {});
      const readBack = await prisma.role.findUnique({
        where: { code: 'SALES' },
        select: { permissions: true }
      });
      expect(readBack).not.toBeNull();
      expect(readBack!.permissions).toEqual(originalPerms);
      await page.request.get('/api/auth/session').catch(() => null);
    }
  });
});

test.describe('五个系统子页面冒烟与移动端横向溢出', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(async ({ page }) => {
    page.setDefaultNavigationTimeout(60_000);
    page.setDefaultTimeout(30_000);
  });

  test('五个系统子页面冒烟与移动端无横向溢出', async ({ page }) => {
    test.setTimeout(240_000);
    await loginAs(page, 'admin');
    await page.goto('/dashboard');
    await dismissReleasePopup(page);

    const overflowFailures: string[] = [];
    for (const item of SMOKE_PAGES) {
      await page.goto(item.path);
      await dismissReleasePopup(page);
      await expect(page.locator('body')).toContainText(item.title, { timeout: 45_000 });
      await expect(
        page.getByRole('heading', { name: item.title, exact: true }).first()
      ).toBeVisible({ timeout: 45_000 });
      if ('tab' in item) {
        const activeTab = page.getByRole('tab', { name: item.tab, exact: true }).first();
        await expect(activeTab).toBeVisible({ timeout: 30_000 });
        await expect(activeTab).toHaveAttribute('aria-selected', 'true');
      }

      const bodyText = await page.locator('body').innerText();
      expect(bodyText).not.toContain('Application error');
      expect(bodyText).not.toContain('Internal Server Error');
      expect(bodyText).not.toContain('Minified React error');

      await page.waitForTimeout(800);
      const dims = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth
      }));
      console.log(`[27 overflow] ${item.path} sw=${dims.sw} iw=${dims.iw}`);
      if (dims.sw > dims.iw + 2) {
        overflowFailures.push(`${item.path} 横向溢出 sw=${dims.sw} iw=${dims.iw}`);
      }
    }
    expect(overflowFailures, '系统新页面页面级横向溢出清单').toEqual([]);

    await page.goto('/admin/trash?tab=business');
    await dismissReleasePopup(page);
    await expect(page.getByRole('tab', { name: '业务回收站', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    const typeSelect = page
      .locator('.ant-select')
      .filter({ has: page.getByLabel('回收类型筛选') })
      .first();
    await expect(typeSelect).toBeVisible({ timeout: 30_000 });
    await typeSelect.click();
    const options = page.locator(
      '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option'
    );
    await expect(options).toHaveText(['全部类型', '客户', '合同', '附件', '公告']);
    const optionTexts = (await options.allTextContents()).map((t) => t.trim());
    console.log(`[27 trash options] ${optionTexts.join(' | ')}`);
    expect(optionTexts).toHaveLength(5);
    expect(optionTexts).toContain('全部类型');
    for (const label of ['客户', '合同', '附件', '公告']) {
      expect(optionTexts).toContain(label);
    }
    expect(optionTexts.some((t) => t.includes('发票') || t.includes('回款'))).toBe(false);
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('回收类型筛选')).toHaveAttribute('aria-expanded', 'false');

    if ((page.viewportSize()?.width ?? 1280) >= 768) {
      await page.goto('/admin/system');
      await dismissReleasePopup(page);
      const body = page.locator('body');
      await expect(body).toContainText('数据库', { timeout: 30_000 });
      await expect(body).toContainText('MinIO', { timeout: 30_000 });
      await expect(body).toContainText('应用', { timeout: 30_000 });
      await expect(
        page.locator('tr.ant-table-row').filter({ hasText: '合同' }).first()
      ).toBeVisible({ timeout: 30_000 });

      const aiBacklog = await prisma.aiTask.count({
        where: { status: { in: ['PENDING', 'RUNNING'] } }
      });
      console.log(`[27 manual job] AiTask PENDING/RUNNING backlog=${aiBacklog}`);
      const candidateCodes =
        aiBacklog === 0
          ? ['ai-task-worker', 'message-archive', 'aging-snapshot']
          : ['message-archive', 'aging-snapshot'];

      let clickedCode: string | null = null;
      let clickedButton: Locator | null = null;
      for (const code of candidateCodes) {
        const row = page.locator('tr.ant-table-row').filter({ hasText: code }).first();
        await expect(row).toBeVisible({ timeout: 30_000 });
        const runBtn = row.getByRole('button', { name: '立即执行', exact: true }).first();
        await expect(runBtn).toBeVisible();
        if (await runBtn.isEnabled()) {
          await runBtn.click();
          clickedCode = code;
          clickedButton = runBtn;
          break;
        }
        console.log(`[27 manual job] ${code} 立即执行当前 disabled（节流或单飞互斥），尝试下一白名单`);
      }

      if (clickedCode && clickedButton) {
        const notice = page
          .locator('.ant-message')
          .getByText(/执行|完成|成功|失败|部分|跳过|未执行/)
          .first();
        await expect(notice).toBeVisible({ timeout: 90_000 });
        console.log(
          `[27 manual job] clicked=${clickedCode} message=${(await notice.innerText()).trim()}`
        );
        await expect(clickedButton).not.toHaveClass(/ant-btn-loading/);
        await expect(body).not.toContainText('Application error');
        await expect(body).not.toContainText('Internal Server Error');
      } else {
        console.log('[27 manual job] 所有白名单任务按钮均 disabled，校验禁用状态存在');
        const disabledBtns = page
          .locator('tr.ant-table-row')
          .filter({ hasText: 'message-archive' })
          .first()
          .getByRole('button', { name: '立即执行', exact: true });
        await expect(disabledBtns.first()).toBeDisabled();
      }
    }
  });
});
