// Playwright 全局前置：写库隔离校验 + 种子测试账号年度邀请会话预认领。
// 背景：每年 1 月窗口内登录邀请弹窗会对未提醒会话弹出并遮罩页面，非年度回顾 E2E 不关闭弹窗会被拦截点击。
// 这里只写 lastPromptedSessionVersion（不改 completedAt / optOut），使 shouldPrompt=false 而 canView/showMenuEntry 不变；
// 年度邀请专项 30-annual-review.spec.ts 通过 page.route mock /api/annual-review/**，不受 DB 预认领影响。
import "dotenv/config";
import { prisma } from "@/server/db/prisma";
import { getAnnualReviewWindow } from "@/lib/annual-review/campaign";

const SEED_EMPLOYEE_NOS = ["admin", "finance", "sales", "ops", "expert"];

function assertPlaywrightE2eDatabase(databaseUrl: string | undefined): URL {
  if (!databaseUrl) {
    throw new Error("[e2e globalSetup] DATABASE_URL 未设置，拒绝运行 E2E");
  }
  const url = new URL(databaseUrl);
  const isLoopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const isIsolatedCiDb = isLoopback && url.pathname.startsWith("/qt_biz_ci_");
  const isGithubActionsLoopback = process.env.GITHUB_ACTIONS === "true" && isLoopback;
  if (!isIsolatedCiDb && !isGithubActionsLoopback) {
    throw new Error(
      `[e2e globalSetup] 拒绝向非隔离库写 E2E 数据：当前 ${url.pathname} (host=${url.hostname})，请将 DATABASE_URL 指向 /qt_biz_ci_test`
    );
  }
  return url;
}

export default async function globalSetup(): Promise<void> {
  const url = assertPlaywrightE2eDatabase(process.env.DATABASE_URL);
  const win = getAnnualReviewWindow();
  const now = new Date();
  const users = await prisma.user.findMany({
    where: { employeeNo: { in: SEED_EMPLOYEE_NOS }, status: "ACTIVE", deletedAt: null },
    select: { id: true, sessionVersion: true }
  });
  for (const user of users) {
    await prisma.annualReviewUserState.upsert({
      where: { userId_reviewYear: { userId: user.id, reviewYear: win.reviewYear } },
      update: { lastPromptedSessionVersion: user.sessionVersion },
      create: {
        userId: user.id,
        reviewYear: win.reviewYear,
        lastPromptedSessionVersion: user.sessionVersion,
        lastPromptedAt: now
      }
    });
  }
  console.log(
    `[e2e globalSetup] DB=${url.pathname} 已为 ${users.length} 个种子账号预认领 ${win.reviewYear} 年度会话提醒`
  );
  await prisma.$disconnect();
}
