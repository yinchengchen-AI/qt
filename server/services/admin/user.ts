// 用户管理服务（仅 ADMIN）
// 护栏：
//   - 不能改/禁/删自己
//   - 不能改/禁/删最后一位 ACTIVE 的 ADMIN
//   - 软删：仅设 deletedAt；保留 audit 引用
import bcrypt from "bcrypt";
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { audit } from "@/server/audit";
import { invalidateAuthCache } from "@/server/auth";
import type { Prisma } from "@prisma/client";
import type { EmployeeProfileUpdateInput } from "@/lib/validators/employee-profile";
import { buildProfileUpdateData, decryptProfile, redactForAudit, linkAttachmentsToProfile, auditSafeValue } from "@/server/services/employee/profile";
import { passwordSchema } from "@/lib/validators/password";

// OWASP 建议 ≥ 12;兼顾登录延迟
const PASSWORD_SALT_ROUNDS = 12;
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*";

function randomPassword(len = 10): string {
  const bytes = new Uint32Array(len);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 0xffffffff);
  }
  let out = "";
  for (let i = 0; i < len; i++) {
    const v = bytes[i] ?? 0;
    out += PASSWORD_ALPHABET[v % PASSWORD_ALPHABET.length];
  }
  return out;
}

function omitPasswordHash<T extends { passwordHash: string }>(row: T): Omit<T, "passwordHash"> {
  const { passwordHash: _omit, ...safe } = row;
  return safe;
}

// list 接口统一禁掉 passwordHash（之前用 include 漏过该字段 → 高危）
const USER_LIST_SELECT = {
  id: true,
  employeeNo: true,
  name: true,
  email: true,
  phone: true,
  roleId: true,
  departmentId: true,
  status: true,
  wechatWorkId: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true
} as const;

export async function listUsers(
  user: SessionUser,
  params: {
    page: number;
    pageSize: number;
    keyword?: string;
    roleId?: string;
    status?: string;
    departmentId?: string;
  }
) {
  requirePermission(user.roleCode, RESOURCE.USER, ACTION.READ);
  const { page, pageSize, keyword, roleId, status, departmentId } = params;
  const where: Prisma.UserWhereInput = {
    deletedAt: null,
    ...(roleId ? { roleId } : {}),
    ...(status ? { status } : {}),
    ...(departmentId ? { departmentId } : {}),
    ...(keyword
      ? {
          OR: [
            { name: { contains: keyword, mode: "insensitive" } },
            { employeeNo: { contains: keyword, mode: "insensitive" } },
            { email: { contains: keyword, mode: "insensitive" } }
          ]
        }
      : {})
  };
  const [list, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      // 显式 select 锁住字段集合,即便后面 schema 加 passwordHash2 也不会外泄
      select: {
        ...USER_LIST_SELECT,
        role: { select: { id: true, code: true, name: true } },
        department: { select: { id: true, code: true, name: true } }
      }
    }),
    prisma.user.count({ where })
  ]);
  return { list, total, page, pageSize };
}
export async function getUser(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.USER, ACTION.READ);
  const u = await prisma.user.findFirst({
    where: { id, deletedAt: null },
    include: { role: true, department: { select: { id: true, code: true, name: true } } }
  });
  if (!u) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  // 不要把 passwordHash 暴露给前端
  const { passwordHash: _omit, ...safe } = u;
  return safe;
}

export async function assertNotSelfAndNotLastAdmin(actor: SessionUser, targetId: string, targetRoleCode: string) {
  if (actor.id === targetId) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "不能对自己执行此操作", 403);
  }
  if (targetRoleCode === "ADMIN") {
    const remaining = await prisma.user.count({
      where: { id: { not: targetId }, role: { code: "ADMIN" }, status: "ACTIVE", deletedAt: null }
    });
    if (remaining === 0) {
      throw new ApiError(ERROR_CODES.FORBIDDEN, "不能改/禁/删最后一位 ADMIN", 403);
    }
  }
}

export type UserCreateInput = {
  employeeNo: string;
  name: string;
  email: string;
  phone?: string;
  roleId: string;
  departmentId?: string;
  status?: "ACTIVE" | "DISABLED";
};

export async function createUser(actor: SessionUser, input: UserCreateInput) {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.CREATE);
  const employeeNo = input.employeeNo.trim().toLowerCase();
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const role = await prisma.role.findUnique({ where: { id: input.roleId } });
  if (!role) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "角色不存在", 400);
  if (input.status === "DISABLED" && role.code === "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "不能直接以 DISABLED 状态创建 ADMIN", 403);
  }
  const existing = await prisma.user.findFirst({
    where: { OR: [{ employeeNo }, { email }] }
  });
  if (existing) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "工号或邮箱已被使用", 409);
  }
  // 改用 10 位随机密码,明文只通过响应一次性返回给创建人;ADMIN 负责转交
  const initialPassword = randomPassword(10);
  const passwordHash = await bcrypt.hash(initialPassword, PASSWORD_SALT_ROUNDS);
  const u = await prisma.user.create({
    data: {
      employeeNo,
      name,
      email,
      phone: input.phone?.trim() || null,
      roleId: input.roleId,
      departmentId: input.departmentId ?? null,
      status: input.status ?? "ACTIVE",
      passwordHash,
      mustChangePassword: true
    }
  });
  await audit(prisma, {
    actorId: actor.id,
    action: "USER_CREATE",
    entity: "User",
    entityId: u.id,
    after: { employeeNo: u.employeeNo, name: u.name, roleCode: role.code }
  });
  // 把明文初始密码返回给调用方;前端应在创建页一次性展示并提示转交
  return { ...omitPasswordHash(u), initialPassword };
}

export type UserUpdateInput = Partial<{
  name: string;
  email: string;
  phone: string | null;
  roleId: string;
  departmentId: string | null;
  status: "ACTIVE" | "DISABLED";
}>;

export async function updateUser(actor: SessionUser, id: string, input: UserUpdateInput) {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.UPDATE);
  const existing = await prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  if (input.roleId && input.roleId !== existing.roleId) {
    const newRole = await prisma.role.findUnique({ where: { id: input.roleId } });
    if (!newRole) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "角色不存在", 400);
    // 改 role 后：新 role 是 ADMIN 时，要确认改完后还有其它 ACTIVE ADMIN
    if (newRole.code === "ADMIN") {
      // 允许切换到 ADMIN，不影响剩余 ADMIN 数（原本不是 ADMIN → 新是 ADMIN，剩余 ≥ 1 不变）
    } else if (existing.role.code === "ADMIN") {
      // 从 ADMIN 改为其它：先校验剩余 ACTIVE ADMIN
      await assertNotSelfAndNotLastAdmin(actor, existing.id, "ADMIN");
    }
  }
  // 改 status 为 DISABLED：原 role 是 ADMIN 时校验
  if (input.status === "DISABLED" && existing.status !== "DISABLED") {
    await assertNotSelfAndNotLastAdmin(actor, existing.id, existing.role.code);
  }
  // 改 name/email/phone/department 都不需要护栏
  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.email !== undefined ? { email: input.email.trim().toLowerCase() } : {}),
      ...(input.phone !== undefined ? { phone: input.phone?.trim() || null } : {}),
      ...(input.roleId !== undefined ? { roleId: input.roleId } : {}),
      ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {})
    }
  });
  invalidateAuthCache(id);
  await audit(prisma, {
    actorId: actor.id,
    action: "USER_UPDATE",
    entity: "User",
    entityId: id,
    before: { name: existing.name, status: existing.status, roleId: existing.roleId },
    after: { name: updated.name, status: updated.status, roleId: updated.roleId }
  });
  return omitPasswordHash(updated);
}

export async function updateUserWithProfile(
  actor: SessionUser,
  id: string,
  userInput: UserUpdateInput,
  profileInput?: EmployeeProfileUpdateInput,
  attachmentIds?: string[]
) {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.UPDATE);
  const existing = await prisma.user.findFirst({
    where: { id, deletedAt: null },
    include: { role: true, profile: true }
  });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);

  // 复用 User 更新护栏
  if (userInput.roleId && userInput.roleId !== existing.roleId) {
    const newRole = await prisma.role.findUnique({ where: { id: userInput.roleId } });
    if (!newRole) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "角色不存在", 400);
    if (newRole.code !== "ADMIN" && existing.role.code === "ADMIN") {
      await assertNotSelfAndNotLastAdmin(actor, existing.id, "ADMIN");
    }
  }
  if (userInput.status === "DISABLED" && existing.status !== "DISABLED") {
    await assertNotSelfAndNotLastAdmin(actor, existing.id, existing.role.code);
  }

  const profileData = profileInput ? buildProfileUpdateData(profileInput) : null;

  const result = await prisma.$transaction(async (tx) => {
    const updatedUser = await tx.user.update({
      where: { id },
      data: {
        ...(userInput.name !== undefined ? { name: userInput.name.trim() } : {}),
        ...(userInput.email !== undefined ? { email: userInput.email.trim().toLowerCase() } : {}),
        ...(userInput.phone !== undefined ? { phone: userInput.phone?.trim() || null } : {}),
        ...(userInput.roleId !== undefined ? { roleId: userInput.roleId } : {}),
        ...(userInput.departmentId !== undefined ? { departmentId: userInput.departmentId } : {}),
        ...(userInput.status !== undefined ? { status: userInput.status } : {})
      }
    });

    let updatedProfile: Record<string, unknown> | null = null;
    const hasProfileData = profileData && Object.keys(profileData).length > 0;
    const hasAttachmentIds = attachmentIds && attachmentIds.length > 0;
    if (hasProfileData || hasAttachmentIds) {
      updatedProfile = await tx.employeeProfile.upsert({
        where: { userId: id },
        create: { userId: id, ...(profileData ?? {}) },
        update: profileData ?? {}
      });
      if (hasAttachmentIds && updatedProfile) {
        await linkAttachmentsToProfile(tx, String(updatedProfile.id), attachmentIds!);
      }
    }

    await audit(tx, {
      actorId: actor.id,
      action: "USER_UPDATE",
      entity: "User",
      entityId: id,
      before: { name: existing.name, status: existing.status, roleId: existing.roleId },
      after: { name: updatedUser.name, status: updatedUser.status, roleId: updatedUser.roleId }
    });

    if (updatedProfile) {
      await audit(tx, {
        actorId: actor.id,
        action: "EMPLOYEE_PROFILE_UPDATE",
        entity: "EmployeeProfile",
        entityId: String(updatedProfile.id),
        before: existing.profile
          ? Object.fromEntries(Object.keys(profileData!).map((k) => [k, auditSafeValue((existing.profile as unknown as Record<string, unknown>)[k])]))
          : null,
        after: redactForAudit(profileData!)
      });
    }

    return { user: updatedUser, profile: updatedProfile };
  });

  invalidateAuthCache(id);

  let profileWithAttachments: Record<string, unknown> | null = null;
  if (result.profile) {
    const refreshed = await prisma.employeeProfile.findUnique({
      where: { id: String(result.profile.id) },
      include: {
        attachments: {
          where: { deletedAt: null },
          orderBy: { uploadedAt: "desc" }
        }
      }
    });
    profileWithAttachments = refreshed as unknown as Record<string, unknown>;
  }

  return {
    user: omitPasswordHash(result.user),
    profile: profileWithAttachments ? decryptProfile(profileWithAttachments) : null
  };
}

export async function softDeleteUser(actor: SessionUser, id: string) {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.DELETE);
  const existing = await prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  await assertNotSelfAndNotLastAdmin(actor, existing.id, existing.role.code);
  await prisma.user.update({ where: { id }, data: { deletedAt: new Date() } });
  invalidateAuthCache(id);
  await audit(prisma, {
    actorId: actor.id,
    action: "USER_DELETE",
    entity: "User",
    entityId: id,
    before: { name: existing.name, employeeNo: existing.employeeNo }
  });
  return { ok: true };
}

export async function resetPassword(actor: SessionUser, id: string, password: string): Promise<void> {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.UPDATE);
  passwordSchema.parse(password);
  const existing = await prisma.user.findFirst({ where: { id, deletedAt: null } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  const passwordHash = await bcrypt.hash(password, PASSWORD_SALT_ROUNDS);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id },
      data: {
        passwordHash,
        mustChangePassword: true,
        failedLoginCount: 0,
        lockedUntil: null,
        lastFailedLoginAt: null,
        sessionVersion: { increment: 1 }
      }
    });
    await tx.passwordResetToken.updateMany({
      where: { userId: id, usedAt: null },
      data: { usedAt: new Date() }
    });
    await audit(tx, {
      actorId: actor.id,
      action: "USER_RESET_PASSWORD",
      entity: "User",
      entityId: id,
      before: { employeeNo: existing.employeeNo },
      after: { mustChangePassword: true, sessionRevoked: true }
    });
  });
  invalidateAuthCache(id);
}

export async function toggleStatus(actor: SessionUser, id: string, status: "ACTIVE" | "DISABLED") {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.UPDATE);
  const existing = await prisma.user.findFirst({ where: { id, deletedAt: null }, include: { role: true } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  if (existing.status === status) {
    return omitPasswordHash(existing); // noop
  }
  if (status === "DISABLED") {
    await assertNotSelfAndNotLastAdmin(actor, existing.id, existing.role.code);
  }
  const updated = await prisma.user.update({ where: { id }, data: { status } });
  invalidateAuthCache(id);
  await audit(prisma, {
    actorId: actor.id,
    action: "USER_TOGGLE_STATUS",
    entity: "User",
    entityId: id,
    before: { status: existing.status },
    after: { status: updated.status }
  });
  return omitPasswordHash(updated);
}


/**
 * Admin 主动踢出某用户的所有设备: +1 sessionVersion, 让所有旧 JWT 立即失效
 *
 * 适用:
 *   - 设备丢失 / 借用归还
 *   - 怀疑账号被盗
 *
 * 不影响 user 自身 role/status, 只是强制重新登录
 */
export async function kickUserSessions(actor: SessionUser, targetUserId: string): Promise<{ newSessionVersion: number }> {
  if (actor.id === targetUserId) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请使用「我的设置」自行登出其他设备,不要踢自己", 400);
  }
  const target = await prisma.user.findFirst({
    where: { id: targetUserId, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, status: true }
  });
  if (!target) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  }
  if (target.status !== "ACTIVE") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "用户非 ACTIVE 状态,无需踢设备", 400);
  }

  // +1 sessionVersion 强制旧 JWT 失效; audit 留 actor/target/newVersion
  const updated = await prisma.user.update({
    where: { id: targetUserId },
    data: { sessionVersion: { increment: 1 } },
    select: { sessionVersion: true }
  });

  // 清缓存,让 2s 内的 jwt callback 立刻看到新 sessionVersion
  invalidateAuthCache(targetUserId);

  await audit(prisma, {
    actorId: actor.id,
    action: "USER_KICK_SESSIONS",
    entity: "User",
    entityId: targetUserId,
    after: {
      employeeNo: target.employeeNo,
      name: target.name,
      newSessionVersion: updated.sessionVersion
    }
  });

  return { newSessionVersion: updated.sessionVersion };
}
