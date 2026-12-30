import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import bcrypt from "bcrypt";
import { prisma } from "@/server/db/prisma";
import { authOptions, invalidateAuthCache } from "@/server/auth";
import { runWithRequestContext } from "@/server/http/request-context";
import { writeLoginAudit } from "@/server/auth/login-audit";
import { ok, ApiError, err } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { passwordSchema } from "@/lib/validators/password";

const BCRYPT_COST = 12;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_CURRENT_PASSWORD_FAILS = 5;

// 防止他人趁已登录会话未锁屏时穷举当前密码（进程内窗口，与 IP 登录限速同策略）。
const failBuckets = new Map<string, { timestamps: number[]; expiresAt: number }>();

function getRecentFails(userId: string, now = Date.now()): number[] {
  const bucket = failBuckets.get(userId);
  const timestamps = bucket ? bucket.timestamps.filter((ts) => now - ts < WINDOW_MS) : [];
  if (timestamps.length === 0) failBuckets.delete(userId);
  return timestamps;
}

function recordFail(userId: string, now = Date.now()): number {
  const timestamps = [...getRecentFails(userId, now), now];
  failBuckets.set(userId, { timestamps, expiresAt: now + WINDOW_MS });
  return timestamps.length;
}

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, "请输入当前密码"),
  newPassword: passwordSchema
});

export async function POST(req: NextRequest) {
  return runWithRequestContext(req, async () => {
    try {
      const session = await getServerSession(authOptions);
      const userId = session?.user?.id;
      if (!userId) {
        throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
      }

      if (getRecentFails(userId).length >= MAX_CURRENT_PASSWORD_FAILS) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "当前密码连续输错次数过多，请 5 分钟后再试", 429);
      }

      const body = await req.json().catch(() => {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请求格式错误", 400);
      });
      const { currentPassword, newPassword } = ChangePasswordSchema.parse(body);

      const user = await prisma.user.findFirst({
        where: { id: userId, deletedAt: null, status: "ACTIVE", isSystem: false },
        select: { id: true, employeeNo: true, passwordHash: true, mustChangePassword: true }
      });
      if (!user) {
        throw new ApiError(ERROR_CODES.UNAUTHORIZED, "账号状态异常，请重新登录", 401);
      }

      const matched = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!matched) {
        const count = recordFail(user.id);
        await writeLoginAudit({
          action: "PASSWORD_CHANGE_FAILED",
          actorId: user.id,
          employeeNo: user.employeeNo,
          reason: `current_password_mismatch(${count}/${MAX_CURRENT_PASSWORD_FAILS})`
        });
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "当前密码不正确", 400);
      }

      if (currentPassword === newPassword) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "新密码不能与当前密码相同", 400);
      }

      const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
      const now = new Date();
      await prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: {
            passwordHash,
            mustChangePassword: false,
            failedLoginCount: 0,
            lockedUntil: null,
            lastFailedLoginAt: null,
            sessionVersion: { increment: 1 }
          }
        });
        await tx.passwordResetToken.updateMany({
          where: { userId: user.id, usedAt: null },
          data: { usedAt: now }
        });
      });

      failBuckets.delete(user.id);
      invalidateAuthCache(user.id);
      await writeLoginAudit({
        action: "PASSWORD_CHANGED",
        actorId: user.id,
        employeeNo: user.employeeNo,
        reason: user.mustChangePassword ? "forced_change" : "self_service"
      });

      // sessionVersion 已递增，当前 JWT 与其余设备会话均失效，客户端需重新登录。
      return ok({ ok: true, reLoginRequired: true });
    } catch (e) {
      return err(e);
    }
  });
}
