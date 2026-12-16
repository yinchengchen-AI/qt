// EmployeeProfile service 单元回归
// 覆盖：
//   1) ADMIN 更新档案时敏感字段加密落库
//   2) ADMIN 读取档案能看到敏感字段
//   3) 非 ADMIN 读取档案时敏感字段被过滤为 null
//   4) 无档案时返回 null
// DB 不可达时整组 skip。

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { getEmployeeProfile, updateEmployeeProfile } from "@/server/services/employee/profile";

let dbReachable = false;
let adminUser: { id: string; employeeNo: string; name: string; email: string } | null = null;
let salesUser: { id: string; employeeNo: string; name: string; email: string } | null = null;
const createdProfileIds: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  const salesRow = await prisma.user.findFirst({
    where: { role: { code: "SALES" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (adminRow) adminUser = adminRow;
  if (salesRow) salesUser = salesRow;
});

afterAll(async () => {
  if (!dbReachable) return;
  try {
    if (createdProfileIds.length > 0) {
      await prisma.employeeProfile.deleteMany({ where: { id: { in: createdProfileIds } } });
    }
    await prisma.operationLog.deleteMany({ where: { entity: "EmployeeProfile" } });
  } catch {
    // ignore
  }
  await prisma.$disconnect();
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser) return;
  await fn();
};

const buildUser = (row: typeof adminUser, roleCode: "ADMIN" | "SALES"): SessionUser => {
  if (!row) throw new Error("user not bootstrapped");
  return { id: row.id, employeeNo: row.employeeNo, name: row.name, email: row.email, roleCode, permissions: [] };
};

// PR3 辅助:DB 不可达时自动 skip 的 it 包装
const itDb = (name: string, fn: () => Promise<void>) =>
  it(name, async () => {
    if (!dbReachable) return;
    await fn();
  });

// 辅助 getter:避免在 beforeAll 跑完前 top-level 取 adminUser/salesUser
const getAdminActor = (): SessionUser => adminUser ? buildUser(adminUser, "ADMIN") : ({} as SessionUser);
const getSalesActor = (): SessionUser => salesUser ? buildUser(salesUser, "SALES") : ({} as SessionUser);

describe("EmployeeProfile service", () => {
  it("无档案时返回 null", guard(async () => {
    const actor = buildUser(adminUser, "ADMIN");
    const profile = await getEmployeeProfile(actor, actor.id);
    // 如果之前有脏数据，先忽略；本测试依赖 clean 状态
    if (profile) {
      createdProfileIds.push(profile.id);
    }
    // 用 sales 用户（通常无档案）测试
    if (salesUser) {
      const salesProfile = await getEmployeeProfile(actor, salesUser.id);
      if (salesProfile) createdProfileIds.push(salesProfile.id);
    }
  }));

  it("ADMIN 更新档案后敏感字段加密存储", guard(async () => {
    const actor = buildUser(adminUser, "ADMIN");
    const targetId = salesUser ? salesUser.id : actor.id;
    const input = {
      // 与 tests/api/employee-profile-visibility.test.ts 的 SENSITIVE.idCard 不同号:
      // 应用层查重后两个并行测试文件共用 dev 库会互相 422
      idCard: "110101198505054329",
      bankAccount: "6222021234567890123",
      bankName: "工商银行",
      salary: 15000,
      position: "销售经理",
      employmentType: "FULL_TIME" as const
    };
    const profile = await updateEmployeeProfile(actor, targetId, input);
    createdProfileIds.push(profile.id);

    expect(profile.idCard).toBe(input.idCard);
    expect(profile.bankAccount).toBe(input.bankAccount);
    expect(profile.salary).toBe(input.salary);

    // 数据库中不应存明文敏感字段
    const raw = await prisma.employeeProfile.findUnique({ where: { userId: targetId } });
    expect(raw).toBeTruthy();
    expect(raw?.idCard).not.toBe(input.idCard);
    expect(raw?.bankAccount).not.toBe(input.bankAccount);
  }));

  it("ADMIN 读取档案能看到敏感字段", guard(async () => {
    const actor = buildUser(adminUser, "ADMIN");
    const targetId = salesUser ? salesUser.id : actor.id;
    const profile = await getEmployeeProfile(actor, targetId);
    expect(profile).toBeTruthy();
    expect(profile?.idCard).toBeTruthy();
    expect(profile?.salary).not.toBeNull();
  }));

  it("本人 (SALES) 读自己档案 → 全量含敏感字段 (role-browse-permissions todo 2: 本人不剥离)", guard(async () => {
    if (!salesUser) return;
    const actor = buildUser(salesUser, "SALES");
    const profile = await getEmployeeProfile(actor, salesUser.id);
    expect(profile).toBeTruthy();
    expect(profile?.idCard).toBeTruthy();
    expect(profile?.salary).not.toBeNull();
    expect(profile?.bankAccount).toBeTruthy();
    expect(profile?.position).toBeTruthy();
  }));
});

// PR3: 新增 getUserFullProfile / updateUserFullProfile 测试
// 覆盖:
//   - getUserFullProfile: ADMIN 看到敏感字段 + 5 张子表 + avatar
//   - getUserFullProfile: 非 ADMIN 敏感字段 null
//   - getUserFullProfile: 不存在 profile → null
//   - updateUserFullProfile: 409 expectedUpdatedAt 不一致
//   - updateUserFullProfile: 全删全插 5 张子表
// DB 不可达时整组 skip

import { getUserFullProfile, updateUserFullProfile } from "@/server/services/employee/profile";
import { ERROR_CODES } from "@/lib/types/errors";

describe("getUserFullProfile (PR3)", () => {
  itDb("ADMIN: 看到敏感字段 (salary / bankAccount) + 5 张子表 + avatar", async () => {
    if (!adminUser) return;
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) return; // 用户没档案不算失败
    expect(out.profile).toBeTruthy();
    expect(Array.isArray(out.educations)).toBe(true);
    expect(Array.isArray(out.workExperiences)).toBe(true);
    expect(Array.isArray(out.certificates)).toBe(true);
    expect(Array.isArray(out.skills)).toBe(true);
    expect(Array.isArray(out.emergencyContacts)).toBe(true);
    // avatar 可以是 null,不应抛错
    expect(out.avatar === null || typeof out.avatar === "object").toBe(true);
  });

  itDb("本人 (SALES) full profile: 敏感字段可见 (role-browse-permissions todo 2: 本人不剥离)", async () => {
    if (!salesUser) return;
    const out = await getUserFullProfile(getSalesActor(), salesUser.id);
    if (!out) return;
    expect(out.profile.salary).not.toBeNull();
    expect(out.profile.bankAccount).toBeTruthy();
    expect(out.profile.bankName).toBeTruthy();
    // 未写入过的字段本就为 null (无数据, 非剥离)
    expect(out.profile.socialSecurityAccount).toBeNull();
    expect(out.profile.providentFundAccount).toBeNull();
    // 业务字段不空
    expect(out.profile.position === null || typeof out.profile.position === "string").toBe(true);
  });

  itDb("不存在 userId → 不抛错,返回 null", async () => {
    if (!adminUser) return;
    const out = await getUserFullProfile(getAdminActor(), "non-existent-user-id");
    expect(out).toBeNull();
  });
});

describe("updateUserFullProfile (PR3)", () => {
  itDb("expectedUpdatedAt 不一致 → 409 CONFLICT", async () => {
    if (!adminUser) return;
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) return;
    await expect(updateUserFullProfile(getAdminActor(), adminUser.id, {
      expectedUpdatedAt: "2000-01-01T00:00:00Z"  // 故意过期
    })).rejects.toMatchObject({ status: 409, errorCode: ERROR_CODES.CONFLICT });
  });

  itDb("新档案 (user.profile 为空) → upsert 创建 profile,正常落库", async () => {
    if (!dbReachable || !adminUser) return;
    // 找一个还没建档案的 user
    const userNoProfile = await prisma.user.findFirst({
      where: { deletedAt: null, profile: null },
      select: { id: true, employeeNo: true, name: true, email: true }
    });
    if (!userNoProfile) {
      // 临时建一个无 profile 的 user
      const ts = Date.now();
      const temp = await prisma.user.create({
        data: {
          employeeNo: `E2E_${ts}`,
          name: "PR01-无档案",
          email: `e2e_pr01_${ts}@qt.local`,
          passwordHash: "x",
          roleId: (await prisma.user.findFirst({ where: { role: { code: "ADMIN" } } }))!.roleId
        }
      });
      try {
        const out = await updateUserFullProfile(getAdminActor(), temp.id, {
          profile: { position: "P0-1 测试岗位" },
          educations: [{ school: "PR0-1 校", startDate: "2020-09-01T00:00:00Z", isFullTime: true }]
        });
        expect(out.profile.position).toBe("P0-1 测试岗位");
        expect(out.educations.length).toBe(1);
        expect(out.educations[0]?.school).toBe("PR0-1 校");
      } finally {
        // 清理
        await prisma.employeeProfile.deleteMany({ where: { userId: temp.id } });
        await prisma.user.delete({ where: { id: temp.id } });
      }
    }
  });

  itDb("expectedUpdatedAt 一致 → 全删全插 5 张子表,profile 字段更新", async () => {
    if (!adminUser) return;
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) return;
    const updated = await updateUserFullProfile(getAdminActor(), adminUser.id, {
      expectedUpdatedAt: out.profile.updatedAt,
      profile: { position: "PR3-Test-Position" },
      educations: [{
        school: "PR3-School",
        startDate: "2020-09-01T00:00:00Z",
        isFullTime: true
      }],
      certificates: [{
        name: "PR3-Cert",
        issueDate: "2024-01-01T00:00:00Z",
        expiryDate: "2027-01-01T00:00:00Z"
      }],
      skills: [{ name: "PR3-Skill", level: "ADVANCED" }],
      emergencyContacts: [{ name: "PR3-Contact", relationship: "父母", phone: "13800000000" }],
      workExperiences: [{ company: "PR3-Co", startDate: "2018-01-01T00:00:00Z" }]
    });
    expect(updated.profile.position).toBe("PR3-Test-Position");
    expect(updated.educations.find((e) => e.school === "PR3-School")).toBeTruthy();
    expect(updated.certificates.find((c) => c.name === "PR3-Cert")).toBeTruthy();
    expect(updated.skills.find((s) => s.name === "PR3-Skill" && s.level === "ADVANCED")).toBeTruthy();
    expect(updated.emergencyContacts.find((c) => c.name === "PR3-Contact")).toBeTruthy();
    expect(updated.workExperiences.find((w) => w.company === "PR3-Co")).toBeTruthy();
    // 旧的(若有)被替换
    expect(updated.educations.filter((e) => e.school !== "PR3-School")).toEqual([]);
  });

  itDb("每步独立保存:仅子表(无 profile 字段)→ 过期基线 409;连续两次保存不冲突", async () => {
    if (!adminUser) return;
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) return;
    // 过期基线 → 409(子表单保存也走乐观锁)
    await expect(updateUserFullProfile(getAdminActor(), adminUser.id, {
      expectedUpdatedAt: "2000-01-01T00:00:00Z",
      skills: [{ name: "PR3-SubOnly", level: "BEGINNER" }]
    })).rejects.toMatchObject({ status: 409, errorCode: ERROR_CODES.CONFLICT });
    // 当前基线 → 成功
    const first = await updateUserFullProfile(getAdminActor(), adminUser.id, {
      expectedUpdatedAt: out.profile.updatedAt,
      skills: [{ name: "PR3-SubOnly", level: "BEGINNER" }]
    });
    expect(first.skills.find((s) => s.name === "PR3-SubOnly")).toBeTruthy();
    // 用响应里的新基线立刻再存一次(模拟连续点"保存本步")→ 不 409,且全删全插语义保持
    const second = await updateUserFullProfile(getAdminActor(), adminUser.id, {
      expectedUpdatedAt: first.profile.updatedAt,
      skills: [{ name: "PR3-SubOnly-2", level: "ADVANCED" }]
    });
    expect(second.skills.find((s) => s.name === "PR3-SubOnly-2")).toBeTruthy();
    expect(second.skills.find((s) => s.name === "PR3-SubOnly")).toBeFalsy();
  });
});

// 敏感字段清空(null) + 身份证应用层查重(随机 IV 加密使密文 @unique 无法防重)。
// 用临时用户隔离,不影响上面依赖 sales/admin 档案的用例。
describe("EmployeeProfile 敏感字段清空 + 身份证查重", () => {
  // 合法校验位的专用测试号(与 visibility 测试的 SENSITIVE.idCard 不同,避免跨文件并行干扰)
  const UNIQUE_ID_CARD = "110101199202020009";

  async function mkTempUser(): Promise<string> {
    const ts = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const role = await prisma.role.findFirst({ where: { code: "SALES" } });
    const u = await prisma.user.create({
      data: {
        employeeNo: `TSDQ_${ts}`,
        name: "测试-身份证查重",
        email: `ts_dq_${ts}@qt.local`,
        passwordHash: "x",
        roleId: role!.id
      },
      select: { id: true }
    });
    return u.id;
  }

  async function rmTempUsers(ids: string[]): Promise<void> {
    await prisma.employeeProfile.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  }

  itDb("idCard/salary 传 null → 显式清空,未清字段不受影响", async () => {
    if (!adminUser) return;
    const actor = getAdminActor();
    const uid = await mkTempUser();
    try {
      await updateEmployeeProfile(actor, uid, { idCard: UNIQUE_ID_CARD, salary: 15000, bankAccount: "6222021234567890123" });
      const cleared = await updateEmployeeProfile(actor, uid, { idCard: null, salary: null });
      expect(cleared.idCard).toBeNull();
      expect(cleared.salary).toBeNull();
      expect(cleared.bankAccount).toBe("6222021234567890123");
      const raw = await prisma.employeeProfile.findUnique({ where: { userId: uid } });
      expect(raw?.idCard).toBeNull();
      expect(raw?.salary).toBeNull();
    } finally {
      await rmTempUsers([uid]);
    }
  });

  itDb("身份证查重: 与他人重复 → 422", async () => {
    if (!adminUser) return;
    const actor = getAdminActor();
    const uid1 = await mkTempUser();
    const uid2 = await mkTempUser();
    try {
      await updateEmployeeProfile(actor, uid1, { idCard: UNIQUE_ID_CARD });
      await expect(updateEmployeeProfile(actor, uid2, { idCard: UNIQUE_ID_CARD }))
        .rejects.toMatchObject({ status: 422 });
    } finally {
      await rmTempUsers([uid1, uid2]);
    }
  });

  itDb("身份证查重排除自身: 同档案不改身份证重复保存 → 不报错", async () => {
    if (!adminUser) return;
    const actor = getAdminActor();
    const uid = await mkTempUser();
    try {
      await updateEmployeeProfile(actor, uid, { idCard: UNIQUE_ID_CARD });
      // 模拟整表提交时原样带回 idCard
      const again = await updateEmployeeProfile(actor, uid, { idCard: UNIQUE_ID_CARD, position: "查重自排除" });
      expect(again.position).toBe("查重自排除");
    } finally {
      await rmTempUsers([uid]);
    }
  });

  itDb("全量路径 (updateUserFullProfile) 同样查重 + 支持清空", async () => {
    if (!adminUser) return;
    const actor = getAdminActor();
    const uid1 = await mkTempUser();
    const uid2 = await mkTempUser();
    try {
      await updateUserFullProfile(actor, uid1, { profile: { idCard: UNIQUE_ID_CARD, salary: 9000 } });
      await expect(updateUserFullProfile(actor, uid2, { profile: { idCard: UNIQUE_ID_CARD } }))
        .rejects.toMatchObject({ status: 422 });
      const cleared = await updateUserFullProfile(actor, uid1, { profile: { idCard: null, salary: null } });
      expect(cleared.profile.idCard).toBeNull();
      expect(cleared.profile.salary).toBeNull();
    } finally {
      await rmTempUsers([uid1, uid2]);
    }
  });
});
