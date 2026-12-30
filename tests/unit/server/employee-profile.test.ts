// EmployeeProfile service 单元回归
// 覆盖：
//   1) ADMIN 更新档案时敏感字段加密落库
//   2) ADMIN 读取档案能看到敏感字段
//   3) 非 ADMIN 读取档案时敏感字段被过滤为 null
//   4) 无档案时返回 null
// DB 不可达时整组 skip。

import { describe, it, expect, beforeAll, afterAll, type TestContext } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { getEmployeeProfile, updateEmployeeProfile } from "@/server/services/employee/profile";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

let dbReachable = false;
let adminUser: { id: string; employeeNo: string; name: string; email: string } | null = null;
let salesUser: { id: string; employeeNo: string; name: string; email: string } | null = null;
let noProfileUser: { id: string; employeeNo: string; name: string; email: string } | null = null;
const createdProfileIds: string[] = [];
const tempUserIds: string[] = [];
const USER_PREFIX = "T8FIX_EMP";
const PASSWORD_HASH = "$2b$10$RI6nkQoChJegLUQcLtfZdu3/xDZhrDzbovWI9TwYZCIEq19THR0UO";

async function mkTempUser(label = "TMP"): Promise<string> {
  const role = await prisma.role.findUnique({ where: { code: "SALES" }, select: { id: true } });
  if (!role) throw new Error("fixture setup failed: SALES role missing");
  const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const employeeNo = `${USER_PREFIX}_${uniq}_${label}`;
  const u = await prisma.user.create({
    data: {
      employeeNo,
      name: `测试-${label}`,
      email: `${employeeNo.toLowerCase()}@t8fix.test`,
      passwordHash: PASSWORD_HASH,
      roleId: role.id,
      status: "ACTIVE",
      isSystem: false
    },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  tempUserIds.push(u.id);
  return u.id;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const adminRole = await prisma.role.findUnique({ where: { code: "ADMIN" }, select: { id: true } });
  const salesRole = await prisma.role.findUnique({ where: { code: "SALES" }, select: { id: true } });
  if (!adminRole || !salesRole) {
    throw new Error("fixture setup failed: 缺少 ADMIN/SALES 角色（请先 npm run seed）");
  }
  const createRow = async (roleId: string, label: string) => {
    const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const employeeNo = `${USER_PREFIX}_${uniq}_${label}`;
    const u = await prisma.user.create({
      data: {
        employeeNo,
        name: `测试-${label}`,
        email: `${employeeNo.toLowerCase()}@t8fix.test`,
        passwordHash: PASSWORD_HASH,
        roleId,
        status: "ACTIVE",
        isSystem: false
      },
      select: { id: true, employeeNo: true, name: true, email: true }
    });
    tempUserIds.push(u.id);
    return u;
  };
  adminUser = await createRow(adminRole.id, "ADMIN");
  salesUser = await createRow(salesRole.id, "SALES");
  noProfileUser = await createRow(salesRole.id, "NOPROF");

  const adminActor: SessionUser = { ...adminUser, roleCode: "ADMIN", permissions: [] };
  const adminProfile = await updateEmployeeProfile(adminActor, adminUser.id, {
    salary: 20000,
    bankAccount: "6222021234567890456",
    bankName: "工商银行",
    position: "系统管理员"
  });
  createdProfileIds.push(adminProfile.id);
  const salesProfile = await updateEmployeeProfile(adminActor, salesUser.id, {
    salary: 15000,
    bankAccount: "6222021234567890123",
    bankName: "工商银行",
    position: "销售经理"
  });
  createdProfileIds.push(salesProfile.id);
});

afterAll(async () => {
  if (!dbReachable) return;
  await runCleanupSteps(
    [
      {
        name: "按追踪 id 删除员工档案",
        run: async () => {
          if (createdProfileIds.length > 0) {
            await prisma.employeeProfile.deleteMany({ where: { id: { in: createdProfileIds } } });
          }
        },
      },
      {
        name: "按自建用户删除员工档案",
        run: async () => {
          if (tempUserIds.length > 0) {
            await prisma.employeeProfile.deleteMany({ where: { userId: { in: tempUserIds } } });
          }
        },
      },
      {
        name: "清理自建用户操作日志",
        run: async () => {
          if (tempUserIds.length > 0) {
            await prisma.operationLog.deleteMany({ where: { actorId: { in: tempUserIds } } });
          }
        },
      },
      {
        name: "删除自建临时用户",
        run: async () => {
          if (tempUserIds.length > 0) {
            await prisma.user.deleteMany({ where: { id: { in: tempUserIds } } });
          }
        },
      },
    ],
    () => prisma.$disconnect(),
  );
});

const guard = (fn: () => Promise<void>) => async (ctx: TestContext) => {
  if (!dbReachable) {
    ctx.skip();
    return;
  }
  if (!adminUser || !salesUser || !noProfileUser) {
    throw new Error("fixture setup failed: employee-profile user fixtures not initialized");
  }
  await fn();
};

const buildUser = (row: typeof adminUser, roleCode: "ADMIN" | "SALES"): SessionUser => {
  if (!row) throw new Error("user not bootstrapped");
  return { id: row.id, employeeNo: row.employeeNo, name: row.name, email: row.email, roleCode, permissions: [] };
};

// PR3 辅助:DB 不可达时自动 skip 的 it 包装
const itDb = (name: string, fn: () => Promise<void>) =>
  it(name, async (ctx) => {
    if (!dbReachable) {
      ctx.skip();
      return;
    }
    await fn();
  });

// 辅助 getter:避免在 beforeAll 跑完前 top-level 取 adminUser/salesUser
const getAdminActor = (): SessionUser => adminUser ? buildUser(adminUser, "ADMIN") : ({} as SessionUser);
const getSalesActor = (): SessionUser => salesUser ? buildUser(salesUser, "SALES") : ({} as SessionUser);

describe("EmployeeProfile service", () => {
  it("无档案时返回 null", guard(async () => {
    const actor = buildUser(adminUser, "ADMIN");
    if (!noProfileUser) throw new Error("fixture setup failed: noProfileUser missing");
    const profile = await getEmployeeProfile(actor, noProfileUser.id);
    expect(profile).toBeNull();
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
    if (!salesUser) throw new Error("fixture setup failed: salesUser missing");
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
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) throw new Error("fixture setup failed: admin full profile missing");
    expect(out.profile).toBeTruthy();
    expect(out.profile.salary).not.toBeNull();
    expect(out.profile.bankAccount).toBeTruthy();
    expect(Array.isArray(out.educations)).toBe(true);
    expect(Array.isArray(out.workExperiences)).toBe(true);
    expect(Array.isArray(out.certificates)).toBe(true);
    expect(Array.isArray(out.skills)).toBe(true);
    expect(Array.isArray(out.emergencyContacts)).toBe(true);
    // avatar 可以是 null,不应抛错
    expect(out.avatar === null || typeof out.avatar === "object").toBe(true);
  });

  itDb("本人 (SALES) full profile: 敏感字段可见 (role-browse-permissions todo 2: 本人不剥离)", async () => {
    if (!salesUser) throw new Error("fixture setup failed: salesUser missing");
    const out = await getUserFullProfile(getSalesActor(), salesUser.id);
    if (!out) throw new Error("fixture setup failed: sales full profile missing");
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
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
    const out = await getUserFullProfile(getAdminActor(), "non-existent-user-id");
    expect(out).toBeNull();
  });
});

describe("updateUserFullProfile (PR3)", () => {
  itDb("expectedUpdatedAt 不一致 → 409 CONFLICT", async () => {
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) throw new Error("fixture setup failed: admin full profile missing");
    await expect(updateUserFullProfile(getAdminActor(), adminUser.id, {
      expectedUpdatedAt: "2000-01-01T00:00:00Z"  // 故意过期
    })).rejects.toMatchObject({ status: 409, errorCode: ERROR_CODES.CONFLICT });
  });

  itDb("新档案 (user.profile 为空) → upsert 创建 profile,正常落库", async () => {
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
    // 始终自建全新的无 profile 临时用户, 不依赖库里恰好存在无档案用户
    const tempId = await mkTempUser("NOPROF_UPSERT");
    try {
      expect(await getUserFullProfile(getAdminActor(), tempId)).toBeNull();
      const out = await updateUserFullProfile(getAdminActor(), tempId, {
        profile: { position: "P0-1 测试岗位" },
        educations: [{ school: "PR0-1 校", startDate: "2020-09-01T00:00:00Z", isFullTime: true }]
      });
      createdProfileIds.push(out.profile.id);
      expect(out.profile.position).toBe("P0-1 测试岗位");
      expect(out.educations.length).toBe(1);
      expect(out.educations[0]?.school).toBe("PR0-1 校");
      const saved = await prisma.employeeProfile.findUnique({ where: { userId: tempId } });
      expect(saved?.position).toBe("P0-1 测试岗位");
    } finally {
      // 清理临时 profile、日志与临时用户 (子表随 profile Cascade 清理)
      // 测试中途局部清理不传 disconnect, 每步独立隔离, 失败在跑完所有步骤后汇总抛出
      await runCleanupSteps([
        {
          name: "删除新档案用例临时员工档案",
          run: () => prisma.employeeProfile.deleteMany({ where: { userId: tempId } }),
        },
        {
          name: "删除新档案用例临时用户",
          run: () => prisma.user.deleteMany({ where: { id: tempId } }),
        },
      ]);
    }
  });

  itDb("expectedUpdatedAt 一致 → 全删全插 5 张子表,profile 字段更新", async () => {
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) throw new Error("fixture setup failed: admin full profile missing");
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
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
    const out = await getUserFullProfile(getAdminActor(), adminUser.id);
    if (!out) throw new Error("fixture setup failed: admin full profile missing");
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

  async function rmTempUsers(ids: string[]): Promise<void> {
    await runCleanupSteps([
      {
        name: "删除身份证查重用例临时员工档案",
        run: () => prisma.employeeProfile.deleteMany({ where: { userId: { in: ids } } }),
      },
      {
        name: "删除身份证查重用例临时用户",
        run: () => prisma.user.deleteMany({ where: { id: { in: ids } } }),
      },
    ]);
  }

  itDb("idCard/salary 传 null → 显式清空,未清字段不受影响", async () => {
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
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
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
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
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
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
    if (!adminUser) throw new Error("fixture setup failed: adminUser missing");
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
