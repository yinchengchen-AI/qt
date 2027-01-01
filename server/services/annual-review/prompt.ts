import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { ACTION, hasPermission, RESOURCE } from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import type {
  AnnualReviewAction,
  AnnualReviewPromptData,
  AnnualReviewStateSnapshot,
  AnnualReviewStateUpdateResult
} from "@/lib/types/annual-review";
import {
  getAnnualReviewWindow,
  shouldPromptForSession
} from "@/lib/annual-review/campaign";

function isUniqueConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function toSnapshot(row: {
  startedAt: Date | null;
  completedAt: Date | null;
  optOut: boolean;
} | null): AnnualReviewStateSnapshot {
  return {
    startedAt: row?.startedAt?.toISOString() ?? null,
    completedAt: row?.completedAt?.toISOString() ?? null,
    optOut: row?.optOut ?? false
  };
}

/**
 * 查询当前年度回顾窗口提示，并在需要提醒时按 sessionVersion 原子认领本会话一次提醒。
 * 无 STATISTICS.READ 不抛 403（返回 canView=false）；updateMany 行锁在 READ COMMITTED 下重评 WHERE，
 * 保证同 sessionVersion 并发只有一次 count=1；行不存在并发 create 撞 P2002 时安全返回 false。
 */
export async function getAnnualReviewPrompt(
  user: SessionUser,
  now: Date = new Date()
): Promise<AnnualReviewPromptData> {
  const canView = hasPermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const win = getAnnualReviewWindow(now);
  const sessionVersion = typeof user.sessionVersion === "number" ? user.sessionVersion : 0;
  const key = { userId_reviewYear: { userId: user.id, reviewYear: win.reviewYear } };

  let row = await prisma.annualReviewUserState.findUnique({ where: key });
  const eligible = shouldPromptForSession({
    now,
    canView,
    sessionVersion,
    lastPromptedSessionVersion: row?.lastPromptedSessionVersion ?? null,
    completedAt: row?.completedAt ?? null,
    optOut: row?.optOut ?? false
  });

  let shouldPrompt = false;
  if (eligible) {
    const claimed = await prisma.annualReviewUserState.updateMany({
      where: {
        userId: user.id,
        reviewYear: win.reviewYear,
        completedAt: null,
        optOut: false,
        OR: [
          { lastPromptedSessionVersion: null },
          { lastPromptedSessionVersion: { not: sessionVersion } }
        ]
      },
      data: { lastPromptedSessionVersion: sessionVersion, lastPromptedAt: now }
    });
    if (claimed.count > 0) {
      shouldPrompt = true;
    } else if (!row) {
      try {
        row = await prisma.annualReviewUserState.create({
          data: {
            userId: user.id,
            reviewYear: win.reviewYear,
            lastPromptedSessionVersion: sessionVersion,
            lastPromptedAt: now
          }
        });
        shouldPrompt = true;
      } catch (error) {
        if (!isUniqueConflict(error)) throw error;
        shouldPrompt = false;
      }
    }
    row = await prisma.annualReviewUserState.findUnique({ where: key });
  }

  return {
    reviewYear: win.reviewYear,
    campaignYear: win.campaignYear,
    inWindow: win.inWindow,
    windowStart: win.windowStart.toISOString(),
    windowEnd: win.windowEnd.toISOString(),
    canView,
    shouldPrompt,
    showMenuEntry: win.inWindow && canView,
    state: toSnapshot(row)
  };
}

export async function updateAnnualReviewUserState(
  user: SessionUser,
  year: number,
  action: AnnualReviewAction,
  now: Date = new Date()
): Promise<AnnualReviewStateUpdateResult> {
  try {
    await prisma.annualReviewUserState.create({
      data: { userId: user.id, reviewYear: year }
    });
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
  }

  if (action === "start") {
    await prisma.annualReviewUserState.updateMany({
      where: { userId: user.id, reviewYear: year, startedAt: null },
      data: { startedAt: now }
    });
  } else if (action === "complete") {
    await prisma.annualReviewUserState.updateMany({
      where: { userId: user.id, reviewYear: year, completedAt: null },
      data: { completedAt: now }
    });
  } else {
    await prisma.annualReviewUserState.updateMany({
      where: { userId: user.id, reviewYear: year, optOut: false },
      data: { optOut: true, optedOutAt: now }
    });
  }

  const row = await prisma.annualReviewUserState.findUniqueOrThrow({
    where: { userId_reviewYear: { userId: user.id, reviewYear: year } }
  });
  return { reviewYear: year, state: toSnapshot(row) };
}
