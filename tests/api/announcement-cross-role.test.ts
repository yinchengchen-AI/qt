// 公告跨角色可见性 API/Service 回归测试
//
// 覆盖:
//   - ADMIN 发布的 ADMIN-only 公告，SALES list 看不到、get 返回 404
//   - SALES 可见 targetRoles 包含 SALES 的公告
//   - 软删后 SALES 看不到
import { describe, it, expect, beforeAll, afterAll, type TestContext } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import {
  createAnnouncement,
  getAnnouncement,
  listAnnouncements,
  softDeleteAnnouncement
} from "@/server/services/message/announcement";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

let dbReachable = false;
let adminUser: SessionUser | null = null;
let salesUser: SessionUser | null = null;
let opsUser: SessionUser | null = null;
let otherOpsUser: SessionUser | null = null;
const createdAnnouncementIds: string[] = [];
const USER_PREFIX = "T8FIX_ANNC";
const PASSWORD_HASH = "$2b$10$RI6nkQoChJegLUQcLtfZdu3/xDZhrDzbovWI9TwYZCIEq19THR0UO";
const createdUserIds: string[] = [];

async function mkTestUser(roleId: string, roleCode: SessionUser["roleCode"], label: string): Promise<SessionUser> {
  const uniq = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const employeeNo = `${USER_PREFIX}_${uniq}_${label}`;
  const u = await prisma.user.create({
    data: {
      employeeNo,
      name: `${USER_PREFIX}-${label}`,
      email: `${employeeNo.toLowerCase()}@t8fix.test`,
      passwordHash: PASSWORD_HASH,
      roleId,
      status: "ACTIVE",
      isSystem: false,
    },
    select: { id: true, employeeNo: true, name: true, email: true },
  });
  createdUserIds.push(u.id);
  return { ...u, roleCode, permissions: [] };
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const roles = await prisma.role.findMany({
    where: { code: { in: ["ADMIN", "SALES", "OPS"] } },
    select: { id: true, code: true },
  });
  const roleId = (code: string) => {
    const id = roles.find((r) => r.code === code)?.id;
    if (!id) throw new Error(`fixture setup failed: 缺少角色 ${code}（请先 npm run seed）`);
    return id;
  };
  const adminRoleId = roleId("ADMIN");
  const salesRoleId = roleId("SALES");
  const opsRoleId = roleId("OPS");
  adminUser = await mkTestUser(adminRoleId, "ADMIN", "ADMIN");
  salesUser = await mkTestUser(salesRoleId, "SALES", "SALES");
  opsUser = await mkTestUser(opsRoleId, "OPS", "OPS1");
  otherOpsUser = await mkTestUser(opsRoleId, "OPS", "OPS2");
});

afterAll(async () => {
  if (!dbReachable) return;
  await runCleanupSteps(
    [
      {
        name: "按追踪 id 删除公告",
        run: async () => {
          if (createdAnnouncementIds.length > 0) {
            await prisma.announcement.deleteMany({ where: { id: { in: createdAnnouncementIds } } });
          }
        },
      },
      {
        name: "按发布人删除自建用户公告",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.announcement.deleteMany({ where: { publishUserId: { in: createdUserIds } } });
          }
        },
      },
      {
        name: "删除自建用户公告已读记录",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.announcementRead.deleteMany({ where: { userId: { in: createdUserIds } } });
          }
        },
      },
      {
        name: "删除自建用户接收的消息",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.message.deleteMany({ where: { receiverUserId: { in: createdUserIds } } });
          }
        },
      },
      {
        name: "清理自建用户操作日志",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.operationLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
          }
        },
      },
      {
        name: "删除自建临时用户",
        run: async () => {
          if (createdUserIds.length > 0) {
            await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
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
  if (!adminUser || !salesUser) {
    throw new Error("fixture setup failed: announcement-cross-role base users missing");
  }
  await fn();
};

describe("公告跨角色可见性", () => {
  it("SALES 无法读取 ADMIN-only 公告", guard(async () => {
    const a = await createAnnouncement(adminUser!, {
      title: "Admin only",
      content: "confidential",
      targetRoles: ["ADMIN"]
    });
    createdAnnouncementIds.push(a.id);

    const list = await listAnnouncements(salesUser!, { page: 1, pageSize: 100 });
    expect(list.list.some((x) => x.id === a.id)).toBe(false);

    await expect(getAnnouncement(salesUser!, a.id)).rejects.toMatchObject({ status: 404 });
  }));

  it("SALES 可读取目标包含 SALES 的公告", guard(async () => {
    const a = await createAnnouncement(adminUser!, {
      title: "SALES visible",
      content: "content",
      targetRoles: ["SALES"]
    });
    createdAnnouncementIds.push(a.id);

    const got = await getAnnouncement(salesUser!, a.id);
    expect(got.id).toBe(a.id);

    const list = await listAnnouncements(salesUser!, { page: 1, pageSize: 100 });
    expect(list.list.some((x) => x.id === a.id)).toBe(true);
  }));

  it("软删后 SALES 看不到", guard(async () => {
    const a = await createAnnouncement(adminUser!, {
      title: "Will delete",
      content: "content",
      targetRoles: ["SALES"]
    });
    createdAnnouncementIds.push(a.id);
    await softDeleteAnnouncement(adminUser!, a.id);

    const list = await listAnnouncements(salesUser!, { page: 1, pageSize: 100 });
    expect(list.list.some((x) => x.id === a.id)).toBe(false);
  }));
});

// 公告按发文主体管理: 同一角色内非发布人不能改/删他人公告 (见 server/services/message/announcement.ts 护栏)
describe("公告改删归属", () => {
  const guard2 = (fn: () => Promise<void>) => async (ctx: TestContext) => {
    if (!dbReachable) {
      ctx.skip();
      return;
    }
    if (!adminUser || !opsUser || !otherOpsUser) {
      throw new Error("fixture setup failed: announcement-cross-role ops fixtures missing");
    }
    await fn();
  };

  it("OPS 不能编辑他人的公告 (publishUserId != actor.id) -> 403", guard2(async () => {
    const a = await createAnnouncement(opsUser!, {
      title: "by ops-1",
      content: "content",
      targetRoles: []
    });
    createdAnnouncementIds.push(a.id);

    const { updateAnnouncement } = await import("@/server/services/message/announcement");
    await expect(
      updateAnnouncement(otherOpsUser!, a.id, { title: "hijacked" })
    ).rejects.toMatchObject({ status: 403 });
  }));

  it("OPS 不能删除他人的公告 -> 403", guard2(async () => {
    const a = await createAnnouncement(opsUser!, {
      title: "by ops-2",
      content: "content",
      targetRoles: []
    });
    createdAnnouncementIds.push(a.id);

    await expect(softDeleteAnnouncement(otherOpsUser!, a.id)).rejects.toMatchObject({ status: 403 });
  }));

  it("ADMIN 可绕过归属检查, 改删任何人的公告", guard2(async () => {
    const a = await createAnnouncement(opsUser!, {
      title: "by ops-3",
      content: "content",
      targetRoles: []
    });
    createdAnnouncementIds.push(a.id);

    const { updateAnnouncement } = await import("@/server/services/message/announcement");
    const updated = await updateAnnouncement(adminUser!, a.id, { title: "by admin" });
    expect(updated.title).toBe("by admin");
  }));
});
