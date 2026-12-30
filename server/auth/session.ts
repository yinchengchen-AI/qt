import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";

export type { SessionUser } from "@/lib/types/session";

export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  return (session?.user as SessionUser | undefined) ?? null;
}

export async function requireSession(): Promise<SessionUser> {
  const u = await getSessionUser();
  if (!u) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
  if (u.mustChangePassword) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "请先修改登录密码后再操作", 403);
  }
  return u;
}
