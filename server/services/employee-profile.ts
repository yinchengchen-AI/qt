// 员工档案服务
// - 与 User 一对一；不存在时自动创建
// - 敏感字段（身份证、银行卡、社保/公积金账号）写入前加密，读取时解密
// - 非 ADMIN 角色读取时过滤掉敏感字段
import { prisma } from "@/server/db/prisma";
import { Prisma } from "@prisma/client";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { assertNotSelfAndNotLastAdmin } from "@/server/services/user";
import { invalidateAuthCache } from "@/server/auth";
import { audit } from "@/server/audit";
import { encrypt, decrypt } from "@/server/auth/encryption";
import type { EmployeeProfileUpdateInput } from "@/lib/validators/employee-profile";
import type { EmployeeProfileDto } from "@/lib/types/employee-profile";

export const ENCRYPTED_FIELDS = ["idCard", "bankAccount", "socialSecurityAccount", "providentFundAccount"] as const;

// 敏感字段全集(历史"非 ADMIN 不可见"语义, 保留作参考)。
// 当前生效的剥离规则见下方分支: 本人/ADMIN 不剥离; OPS 看他人仅剥离 OPS_HIDDEN_FIELDS。
const ADMIN_ONLY_FIELDS = new Set([
  "idCard",
  "salary",
  "bankAccount",
  "bankName",
  "socialSecurityAccount",
  "providentFundAccount"
]);

// OPS 查看他人档案时被剥离的字段 (ADMIN_ONLY_FIELDS 的子集, 当前仅 salary)
const OPS_HIDDEN_FIELDS: ReadonlySet<string> = new Set(
  [...ADMIN_ONLY_FIELDS].filter((field) => field === "salary")
);

function toIsoString(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
}

function formatAttachments(value: unknown): EmployeeProfileDto["attachments"] {
  if (!Array.isArray(value)) return [];
  return value.map((a) => ({
    id: String((a as Record<string, unknown>).id ?? ""),
    name: String((a as Record<string, unknown>).originalName ?? (a as Record<string, unknown>).name ?? ""),
    mimeType: String((a as Record<string, unknown>).mimeType ?? ""),
    size: Number((a as Record<string, unknown>).size ?? 0),
    uploadedAt: toIsoString((a as Record<string, unknown>).uploadedAt) ?? ""
  })).filter((a) => a.id);
}

export function decryptProfile(profile: Record<string, unknown>): EmployeeProfileDto {
  const out = { ...profile } as unknown as Record<string, unknown>;
  for (const key of ENCRYPTED_FIELDS) {
    const val = profile[key];
    if (typeof val === "string" && val.length > 0) {
      out[key] = decrypt(val);
    }
  }
  // Prisma Decimal / Date 字段转为前端可用类型
  if (out.salary != null && typeof out.salary === "object" && "toNumber" in (out.salary as Record<string, unknown>)) {
    out.salary = (out.salary as { toNumber: () => number }).toNumber();
  }
  const dateFields = [
    "birthday", "entryDate", "probationEndDate", "formalDate", "resignationDate",
    "contractStartDate", "contractEndDate", "createdAt", "updatedAt"
  ] as const;
  for (const key of dateFields) {
    out[key] = toIsoString(out[key]);
  }
  out.attachments = formatAttachments(out.attachments);
  return out as EmployeeProfileDto;
}

export async function linkAttachmentsToProfile(
  tx: Prisma.TransactionClient,
  profileId: string,
  attachmentIds: string[]
): Promise<void> {
  if (!attachmentIds.length) return;
  await tx.attachment.updateMany({
    where: { id: { in: attachmentIds }, deletedAt: null },
    data: { employeeProfileId: profileId }
  });
}

// 入参已经 route 层 zod(employeeProfileUpdateSchema) 严格校验,字段集合即 schema 字段集合,
// 无需再对 Prisma 字段做二次白名单;这里只负责加密与摊平。
export function buildProfileUpdateData(input: EmployeeProfileUpdateInput): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (ENCRYPTED_FIELDS.includes(key as (typeof ENCRYPTED_FIELDS)[number]) && typeof value === "string" && value.length > 0) {
      data[key] = encrypt(value);
    } else {
      data[key] = value;
    }
  }
  return data;
}

export function redactForAudit(data: Record<string, unknown>): Record<string, unknown> {
  const out = { ...data };
  for (const key of ENCRYPTED_FIELDS) {
    if (out[key] != null) out[key] = "***REDACTED***";
  }
  if (out.salary != null) out.salary = "***REDACTED***";
  return out;
}

// 审计 payload 落 OperationLog(Json 字段)前把 Prisma 特殊类型转成 JSON 安全值:
// Decimal(如 salary)带 function 属性无法序列化(历史上第二次更新 salary 必崩,这里兜底);
// Date 统一 ISO 字符串。
export function auditSafeValue(value: unknown): unknown {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && "toNumber" in (value as Record<string, unknown>)) {
    return (value as { toNumber: () => number }).toNumber();
  }
  return value;
}

function stripFields(profile: EmployeeProfileDto, fields: ReadonlySet<string>): EmployeeProfileDto {
  const out = { ...profile };
  for (const key of fields) {
    (out as Record<string, unknown>)[key] = null;
  }
  return out;
}

// 完整员工档案可见性: 仅 本人 / ADMIN / OPS; 其余角色 (SALES/FINANCE/EXPERT) 403
function assertProfileReadable(actor: SessionUser, userId: string): void {
  const privileged = actor.id === userId || actor.roleCode === "ADMIN" || actor.roleCode === "OPS";
  if (!privileged) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "无权查看该员工档案", 403);
  }
}

// 敏感字段视图: 本人/ADMIN 全量; OPS 看他人仅剥离 salary
function visibleProfile(actor: SessionUser, userId: string, decrypted: EmployeeProfileDto): EmployeeProfileDto {
  if (actor.id !== userId && actor.roleCode === "OPS") {
    return stripFields(decrypted, OPS_HIDDEN_FIELDS);
  }
  return decrypted;
}

// 身份证查重: idCard 随机 IV 加密存储,密文永不相同,DB @unique 无法防重,
// 只能在应用层解密比对(员工表量级小,每次保存 O(n) 次解密可接受)。
async function assertIdCardNotDuplicate(idCard: string, excludeProfileId?: string | null): Promise<void> {
  const normalized = idCard.toUpperCase();
  const rows = await prisma.employeeProfile.findMany({
    where: { deletedAt: null, ...(excludeProfileId ? { id: { not: excludeProfileId } } : {}) },
    select: { id: true, idCard: true }
  });
  for (const row of rows) {
    const plain = row.idCard ? decrypt(row.idCard) : null;
    if (plain && plain.toUpperCase() === normalized) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "该身份证号已存在于其他员工档案", 422);
    }
  }
}

export async function getEmployeeProfile(actor: SessionUser, userId: string): Promise<EmployeeProfileDto | null> {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.READ);
  assertProfileReadable(actor, userId);
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: {
      profile: {
        include: {
          attachments: {
            where: { deletedAt: null },
            orderBy: { uploadedAt: "desc" }
          }
        }
      }
    }
  });
  if (!user) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);
  if (!user.profile) return null;

  const decrypted = decryptProfile(user.profile as unknown as Record<string, unknown>);
  return visibleProfile(actor, userId, decrypted);
}

export async function updateEmployeeProfile(
  actor: SessionUser,
  userId: string,
  input: EmployeeProfileUpdateInput
): Promise<EmployeeProfileDto> {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.UPDATE);
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: { profile: true }
  });
  if (!user) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);

  const data = buildProfileUpdateData(input);
  if (typeof input.idCard === "string" && input.idCard.length > 0) {
    // 传明文(加密发生在 buildProfileUpdateData 内, 查重需解密比对)
    await assertIdCardNotDuplicate(input.idCard, user.profile?.id);
  }

  const profile = await prisma.$transaction(async (tx) => {
    const upserted = await tx.employeeProfile.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data
    });
    await audit(tx, {
      actorId: actor.id,
      action: "EMPLOYEE_PROFILE_UPDATE",
      entity: "EmployeeProfile",
      entityId: upserted.id,
      before: user.profile ? Object.fromEntries(Object.keys(data).map((k) => [k, auditSafeValue((user.profile as unknown as Record<string, unknown>)[k])])) : null,
      after: redactForAudit(data)
    });
    return upserted;
  });

  return decryptProfile(profile as unknown as Record<string, unknown>);
}

// ============================================================================
// PR3: 全量档案读写 (含 5 张子表 + 头像 + 409 并发检测)
// ============================================================================

import { listEmployeeEducations } from "./employee-education";
import { listEmployeeWorkExperiences } from "./employee-work-experience";
import { listEmployeeCertificates } from "./employee-certificate";
import { listEmployeeSkills } from "./employee-skill";
import { listEmployeeEmergencyContacts } from "./employee-emergency-contact";
import type { FullEmployeeProfileDto } from "@/lib/types/employee-profile";

export async function getUserFullProfile(actor: SessionUser, userId: string): Promise<FullEmployeeProfileDto | null> {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.READ);
  assertProfileReadable(actor, userId);
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: {
      profile: {
        include: {
          avatarAttachment: { where: { deletedAt: null } },
          // P0-5: 身份证正反面照(PII)仅 ADMIN 在附件列表可见; 非 ADMIN 只回 GENERAL。
          // 注: 这是列表层遮蔽,下载侧 canReadAttachment 才是真管控(本人/ADMIN/OPS)。
          attachments: {
            where: {
              deletedAt: null,
              category: { in: actor.roleCode === "ADMIN" ? ["GENERAL", "ID_CARD_FRONT", "ID_CARD_BACK"] : ["GENERAL"] }
            }
          }
        }
      }
    }
  });
  if (!user?.profile) return null;

  const decrypted = decryptProfile(user.profile as unknown as Record<string, unknown>);
  const profile = visibleProfile(actor, userId, decrypted);

  const [educations, workExperiences, certificates, skills, emergencyContacts] = await Promise.all([
    listEmployeeEducations(actor, user.profile.id),
    listEmployeeWorkExperiences(actor, user.profile.id),
    listEmployeeCertificates(actor, user.profile.id),
    listEmployeeSkills(actor, user.profile.id),
    listEmployeeEmergencyContacts(actor, user.profile.id)
  ]);

  return {
    profile,
    educations,
    workExperiences,
    certificates,
    skills,
    emergencyContacts,
    avatar: user.profile.avatarAttachment ? {
      id: user.profile.avatarAttachment.id,
      name: user.profile.avatarAttachment.originalName,
      mimeType: user.profile.avatarAttachment.mimeType,
      size: user.profile.avatarAttachment.size,
      // P0-3: 头像详情页用 /api/files/raw/[id] 代理下载(走 session cookie 鉴权)
      url: `/api/files/raw/${user.profile.avatarAttachment.id}`
    } : null
  };
}

export type UserFullProfileUpdateInput = {
  user?: Record<string, unknown>;
  profile?: EmployeeProfileUpdateInput;
  educations?: Array<{ school: string; major?: string | null; degree?: string | null; startDate: string; endDate?: string | null; isFullTime?: boolean; remark?: string | null }>;
  workExperiences?: Array<{ company: string; position?: string | null; startDate: string; endDate?: string | null; leaveReason?: string | null; referrer?: string | null; remark?: string | null }>;
  certificates?: Array<{ name: string; number?: string | null; issuer?: string | null; issueDate?: string | null; expiryDate?: string | null; attachmentId?: string | null; remark?: string | null }>;
  skills?: Array<{ name: string; level?: "BEGINNER" | "INTERMEDIATE" | "ADVANCED"; obtainDate?: string | null; remark?: string | null }>;
  emergencyContacts?: Array<{ name: string; relationship: string; phone: string; remark?: string | null }>;
  expectedUpdatedAt?: string;
};

export async function updateUserFullProfile(
  actor: SessionUser,
  userId: string,
  input: UserFullProfileUpdateInput
): Promise<FullEmployeeProfileDto> {
  requirePermission(actor.roleCode, RESOURCE.USER, ACTION.UPDATE);

  // 1. 找 user + profile(可能没有)
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: { profile: true, role: true }
  });
  if (!user) throw new ApiError(ERROR_CODES.NOT_FOUND, "用户不存在", 404);

  // H5 护栏: with-profile 路径改 roleId/status 也必须经过"最后 ADMIN/不能操作自己"校验,
  // 与 updateUser (user.ts:183-201) 语义对齐——此前直接 tx.user.update 完全绕过, 可把最后一位
  // ACTIVE ADMIN 降级/禁用导致系统无可用管理员。
  if (input.user) {
    const userPatch = input.user as { roleId?: string; status?: string };
    if (userPatch.roleId && userPatch.roleId !== user.roleId) {
      const newRole = await prisma.role.findUnique({ where: { id: userPatch.roleId } });
      if (!newRole) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "角色不存在", 400);
      if (newRole.code !== "ADMIN" && user.role.code === "ADMIN") {
        await assertNotSelfAndNotLastAdmin(actor, user.id, "ADMIN");
      }
    }
    if (userPatch.status === "DISABLED" && user.status !== "DISABLED") {
      await assertNotSelfAndNotLastAdmin(actor, user.id, user.role.code);
    }
  }
  // P0-1: 新用户走 PR7 两段式 Modal 时 user.profile 还不存在,允许创建
  const isNewProfile = !user.profile;
  // P1-2: 预检 409 留在事务外(不持有锁),但**真**的并发保护改在事务内
  // 用条件 update (WHERE updatedAt = expected) — PG 原生乐观锁,
  // 影响行数 = 0 即并发覆盖,抛 409。详见下面 tx 里的 updateMany。
  // 此处的 read 只是给用户更早的错误信号,可省;但保留能减少一次 tx rollback。
  if (input.expectedUpdatedAt && user.profile) {
    const expected = new Date(input.expectedUpdatedAt).getTime();
    const actual = user.profile.updatedAt.getTime();
    // 与事务内条件 update(WHERE updatedAt = expected)同一口径: 严格相等。
    // 用 actual > expected 会让"基线超前"(时钟偏差/旧读)预检放行、事务却 409,自相矛盾。
    if (actual !== expected) {
      throw new ApiError(ERROR_CODES.CONFLICT, "档案已被他人修改,请刷新后再试", 409);
    }
  }

  // 3. 归一化 profile 字段(日期转 Date,敏感字段加密)—— 真正落库在下面的事务里
  const profileData = input.profile
    ? buildProfileUpdateData({
        ...input.profile,
        birthday: input.profile.birthday ? new Date(input.profile.birthday) : undefined,
        entryDate: input.profile.entryDate ? new Date(input.profile.entryDate) : undefined,
        probationEndDate: input.profile.probationEndDate ? new Date(input.profile.probationEndDate) : undefined,
        formalDate: input.profile.formalDate ? new Date(input.profile.formalDate) : undefined,
        resignationDate: input.profile.resignationDate ? new Date(input.profile.resignationDate) : undefined,
        contractStartDate: input.profile.contractStartDate ? new Date(input.profile.contractStartDate) : undefined,
        contractEndDate: input.profile.contractEndDate ? new Date(input.profile.contractEndDate) : undefined
      } as EmployeeProfileUpdateInput)
    : {};

  // 身份证查重(同单条更新路径,密文 @unique 防不了重)。传明文,内部解密比对。
  if (typeof input.profile?.idCard === "string" && input.profile.idCard.length > 0) {
    await assertIdCardNotDuplicate(input.profile.idCard, user.profile?.id);
  }

  // 3. 事务:更新 user 字段 + profile 字段 + 全删全插 5 张子表
  await prisma.$transaction(async (tx) => {
    // P0-1: 新档案在事务内创建 —— 之前 create 在事务外,事务失败会留下没有
    // 子表/审计的空壳 profile;并发双建撞 userId 唯一约束时给出明确的 409,
    // 而不是被全局 P2002 兜底映射成误导性的 "编号已存在" 422。
    let profileId: string;
    if (isNewProfile) {
      try {
        const created = await tx.employeeProfile.create({ data: { userId, ...profileData } });
        profileId = created.id;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
          throw new ApiError(ERROR_CODES.CONFLICT, "档案正在被他人并发创建,请刷新后重试", 409);
        }
        throw e;
      }
    } else {
      profileId = user.profile!.id;
    }
    // user 字段更新
    if (input.user && Object.keys(input.user).length > 0) {
      await tx.user.update({ where: { id: userId }, data: input.user });
    }
    // P1-2: 条件 update 拿真原子 409 保护。
    // 每步独立保存时 payload 可能只含子表(profileData 为空),
    // 只要带了 expectedUpdatedAt 且有任一变更,也走条件 updateMany 占位:
    // profile 字段为空时显式 touch updatedAt,影响行数 = 0 即并发覆盖。
    const hasSubtableChange =
      input.educations !== undefined ||
      input.workExperiences !== undefined ||
      input.certificates !== undefined ||
      input.skills !== undefined ||
      input.emergencyContacts !== undefined;
    const hasProfileChange = Object.keys(profileData).length > 0;
    if (!isNewProfile && (hasProfileChange || (input.expectedUpdatedAt && hasSubtableChange))) {
      const where: { id: string; updatedAt?: Date } = { id: profileId };
      if (input.expectedUpdatedAt) {
        where.updatedAt = new Date(input.expectedUpdatedAt);
      }
      const data = hasProfileChange ? profileData : { updatedAt: new Date() };
      const result = await tx.employeeProfile.updateMany({ where, data });
      if (result.count === 0) {
        throw new ApiError(
          ERROR_CODES.CONFLICT,
          "档案已被他人修改,请刷新后再试",
          409
        );
      }
    }
    // 5 张子表全删全插(只有 payload 里有这个 key 才动)
    if (input.educations !== undefined) {
      await tx.employeeEducation.deleteMany({ where: { profileId: profileId } });
      if (input.educations.length > 0) {
        await tx.employeeEducation.createMany({
          data: input.educations.map((e) => ({
            profileId: profileId,
            school: e.school,
            major: e.major ?? null,
            degree: e.degree ?? null,
            startDate: new Date(e.startDate),
            endDate: e.endDate ? new Date(e.endDate) : null,
            isFullTime: e.isFullTime ?? true,
            remark: e.remark ?? null
          }))
        });
      }
    }
    if (input.workExperiences !== undefined) {
      await tx.employeeWorkExperience.deleteMany({ where: { profileId: profileId } });
      if (input.workExperiences.length > 0) {
        await tx.employeeWorkExperience.createMany({
          data: input.workExperiences.map((w) => ({
            profileId: profileId,
            company: w.company,
            position: w.position ?? null,
            startDate: new Date(w.startDate),
            endDate: w.endDate ? new Date(w.endDate) : null,
            leaveReason: w.leaveReason ?? null,
            referrer: w.referrer ?? null,
            remark: w.remark ?? null
          }))
        });
      }
    }
    if (input.certificates !== undefined) {
      await tx.employeeCertificate.deleteMany({ where: { profileId: profileId } });
      if (input.certificates.length > 0) {
        await tx.employeeCertificate.createMany({
          data: input.certificates.map((c) => ({
            profileId: profileId,
            name: c.name,
            number: c.number ?? null,
            issuer: c.issuer ?? null,
            issueDate: c.issueDate ? new Date(c.issueDate) : null,
            expiryDate: c.expiryDate ? new Date(c.expiryDate) : null,
            attachmentId: c.attachmentId ?? null,
            remark: c.remark ?? null
          }))
        });
      }
    }
    if (input.skills !== undefined) {
      await tx.employeeSkill.deleteMany({ where: { profileId: profileId } });
      if (input.skills.length > 0) {
        await tx.employeeSkill.createMany({
          data: input.skills.map((s) => ({
            profileId: profileId,
            name: s.name,
            level: s.level ?? "INTERMEDIATE",
            obtainDate: s.obtainDate ? new Date(s.obtainDate) : null,
            remark: s.remark ?? null
          }))
        });
      }
    }
    if (input.emergencyContacts !== undefined) {
      await tx.employeeEmergencyContact.deleteMany({ where: { profileId: profileId } });
      if (input.emergencyContacts.length > 0) {
        await tx.employeeEmergencyContact.createMany({
          data: input.emergencyContacts.map((c) => ({
            profileId: profileId,
            name: c.name,
            relationship: c.relationship,
            phone: c.phone,
            remark: c.remark ?? null
          }))
        });
      }
    }
    // P1-1: 审计 payload 补 subtableCounts + profile 字段名(不记值,防塞爆日志)
    const subtableCounts: Record<string, number> = {
      educations: input.educations?.length ?? 0,
      workExperiences: input.workExperiences?.length ?? 0,
      certificates: input.certificates?.length ?? 0,
      skills: input.skills?.length ?? 0,
      emergencyContacts: input.emergencyContacts?.length ?? 0
    };
    const profileFieldsChanged = Object.keys(profileData);
    const userFieldsChanged = input.user ? Object.keys(input.user) : [];

    await audit(tx, {
      actorId: actor.id,
      action: "EMPLOYEE_PROFILE_REPLACE",
      entity: "EmployeeProfile",
      entityId: profileId,
      before: isNewProfile ? null : { updatedAt: user.profile!.updatedAt },
      after: {
        updatedAt: new Date(),
        subtableCounts,
        profileFieldsChanged,
        userFieldsChanged
      }
    });
  });

  // roleId/status 变更后失效会话缓存, 使新角色/禁用状态及时生效 (与 updateUser 一致)
  const userPatch = (input.user ?? {}) as { roleId?: string; status?: string };
  if (userPatch.roleId !== undefined || userPatch.status !== undefined) {
    invalidateAuthCache(userId);
  }

  return (await getUserFullProfile(actor, userId))!;
}
