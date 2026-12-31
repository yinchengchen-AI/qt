import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";

export type { SessionUser } from "@/lib/types/session";

export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  const u = session?.user as SessionUser | undefined;
  // session 回调在 JWT 被踢下线返回 null 时会得到空/残缺 user，不能把仅有 name/email 的对象当已登录身份
  if (!u || typeof u.id !== "string" || !u.id || typeof u.roleCode !== "string" || !u.roleCode) return null;
  return u;
}

export async function requireSession(): Promise<SessionUser> {
  const u = await getSessionUser();
  if (!u) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
  if (u.mustChangePassword) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "请先修改登录密码后再操作", 403);
  }
  return u;
}
