import { NextRequest } from "next/server";
import { z } from "zod";
import bcrypt from "bcrypt";
import { prisma } from "@/server/db/prisma";
import { runWithRequestContext } from "@/server/http/request-context";
import { writeLoginAudit } from "@/server/auth/login-audit";
import { consumeResetToken } from "@/server/auth/password-reset";
import { invalidateAuthCache } from "@/server/auth";
import { ok, ApiError, err } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { passwordSchema } from "@/lib/validators/password";

const BCRYPT_COST = 12;

const ConfirmSchema = z.object({
  token: z.string().min(8).max(256),
  newPassword: passwordSchema
});

export async function POST(req: NextRequest) {
  return runWithRequestContext(req, async () => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请求格式错误", 400);
    }

    const parsed = ConfirmSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        ERROR_CODES.VALIDATION_FAILED,
        parsed.error.issues[0]?.message ?? "token 与新密码格式不正确",
        400
      );
    }
    const { token, newPassword } = parsed.data;

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
      ?? req.headers.get("x-real-ip")
      ?? null;
    const ua = req.headers.get("user-agent");

    // 先 hash 密码, 缩短事务内持锁时间
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);

    // token 消费 + 写密码在同一事务, 防止并发重复消费同一 token
    const result = await prisma.$transaction(async (tx) => {
      const consumed = await consumeResetToken({ tx, token, ip, userAgent: ua });
      if (!consumed.ok) return consumed;
      await tx.user.update({
        where: { id: consumed.userId },
        data: {
          passwordHash,
          mustChangePassword: false,
          failedLoginCount: 0,
          lockedUntil: null,
          lastFailedLoginAt: null,
          sessionVersion: { increment: 1 }
        }
      });
      // 一次改密后作废该账号其余未使用的重置链接，避免旧链接再次改密。
      await tx.passwordResetToken.updateMany({
        where: { userId: consumed.userId, usedAt: null },
        data: { usedAt: new Date() }
      });
      return consumed;
    });

    if (!result.ok) {
      await writeLoginAudit({
        action: "PASSWORD_RESET_INVALID",
        reason: result.reason
      });
      // 对外统一说 "链接无效或已过期", 不区分 NOT_FOUND / EXPIRED / ALREADY_USED (防探测)
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "重置链接无效或已过期", 400);
    }

    invalidateAuthCache(result.userId);
    await writeLoginAudit({
      action: "PASSWORD_RESET_CONSUMED",
      actorId: result.userId
    });
    await writeLoginAudit({
      action: "PASSWORD_CHANGED",
      actorId: result.userId
    });

    return ok({ ok: true });
  }).catch((e) => err(e));
}
