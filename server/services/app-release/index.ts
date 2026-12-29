// AppRelease 服务:应用更新记录
//
// 与 Announcement 的区别:
//   - Announcement 是一次性公告 (有生效期 / 目标角色 / 置顶),可按 targetRoles 过滤可见性。
//   - AppRelease 是发版日志,全员可见;每位用户单独追踪"是否已读"通过 AppReleaseRead。
//
// 可见性策略:deletedAt IS NULL (没有 targetRoles 概念);任一登录用户都能 list/get。
//
// 写入路径:全自动发布 — scripts/release/publish.ts(deploy.sh 在镜像构建后执行)
// 直接用 Prisma 写库,不经本服务;手工创建/编辑/删除入口已移除。
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { Prisma } from "@prisma/client";

/** list 通用 where:已发布 + 未删;keyword 在 title/summary/version 上做大小写不敏感搜索;importantOnly 仅看重要版本 */
function baseWhere(keyword?: string, importantOnly?: boolean): Prisma.AppReleaseWhereInput {
  return {
    AND: [
      { deletedAt: null },
      ...(importantOnly ? [{ important: true }] : []),
      ...(keyword
        ? [
            {
              OR: [
                { title: { contains: keyword, mode: "insensitive" as Prisma.QueryMode } },
                { summary: { contains: keyword, mode: "insensitive" as Prisma.QueryMode } },
                { version: { contains: keyword, mode: "insensitive" as Prisma.QueryMode } }
              ]
            }
          ]
        : [])
    ]
  };
}

export async function listReleases(
  user: SessionUser,
  params: { page: number; pageSize: number; keyword?: string; importantOnly?: boolean }
) {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.READ);
  const { page, pageSize, keyword, importantOnly } = params;
  const where = baseWhere(keyword, importantOnly);
  const [list, total] = await Promise.all([
    prisma.appRelease.findMany({
      where,
      // 纯时间倒序:important 只影响弹窗视觉与未读首条选择,不在列表页置顶
      orderBy: [{ publishedAt: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize
    }),
    prisma.appRelease.count({ where })
  ]);
  return { list, total, page, pageSize };
}

/** 给 popup 用的"未读首条"查询:最新一条用户尚未标记已读的 release。
 * 三个查询包在 prisma.$transaction 里,避免并发标记已读时 race。
 */
export async function getLatestUnreadRelease(user: SessionUser) {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.READ);
  const [release, totalPublished, totalRead] = await prisma.$transaction([
    prisma.appRelease.findFirst({
      where: {
        deletedAt: null,
        reads: { none: { userId: user.id } }
      },
      orderBy: [{ important: "desc" }, { publishedAt: "desc" }, { id: "desc" }]
    }),
    prisma.appRelease.count({ where: { deletedAt: null } }),
    prisma.appReleaseRead.count({ where: { userId: user.id } })
  ]);
  return { release, totalPublished, totalRead };
}

export async function getRelease(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.READ);
  const r = await prisma.appRelease.findFirst({ where: { id, deletedAt: null } });
  if (!r) throw new ApiError(ERROR_CODES.NOT_FOUND, "更新记录不存在", 404);
  return r;
}

/** 标记某条 release 为当前用户已读 */
export async function markReleaseRead(user: SessionUser, releaseId: string) {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.READ);
  const r = await prisma.appRelease.findFirst({ where: { id: releaseId, deletedAt: null } });
  if (!r) throw new ApiError(ERROR_CODES.NOT_FOUND, "更新记录不存在", 404);
  const row = await prisma.appReleaseRead.upsert({
    where: { userId_releaseId: { userId: user.id, releaseId } },
    create: { userId: user.id, releaseId, readAt: new Date() },
    update: {} // 已存在不更新 readAt,保持首次已读时间
  });
  return row;
}

/** 全部标为已读:差集批量插入,不更新已有 readAt;无可插记录时不空调 createMany */
export async function markAllReleasesRead(user: SessionUser): Promise<{ markedCount: number }> {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.READ);
  const [all, read] = await Promise.all([
    prisma.appRelease.findMany({ where: { deletedAt: null }, select: { id: true } }),
    prisma.appReleaseRead.findMany({ where: { userId: user.id }, select: { releaseId: true } })
  ]);
  const readSet = new Set(read.map((r) => r.releaseId));
  const missing = all.filter((r) => !readSet.has(r.id));
  if (missing.length === 0) return { markedCount: 0 };
  const res = await prisma.appReleaseRead.createMany({
    data: missing.map((r) => ({ userId: user.id, releaseId: r.id })),
    skipDuplicates: true
  });
  return { markedCount: res.count };
}

export type ReleaseReadStats = {
  totalUsers: number;
  readCount: number;
  unreadCount: number;
  readRate: number;
  readers: Array<{ id: string; name: string; employeeNo: string; readAt: string }>;
  nonReaders: Array<{ id: string; name: string; employeeNo: string; roleName: string }>;
};

/** 只读阅读统计:仅 APP_RELEASE.UPDATE(默认 ADMIN)可看;应读对象为非系统、未删的 ACTIVE 用户 */
export async function getReleaseReadStats(user: SessionUser, releaseId: string): Promise<ReleaseReadStats> {
  requirePermission(user.roleCode, RESOURCE.APP_RELEASE, ACTION.UPDATE);
  const release = await prisma.appRelease.findFirst({
    where: { id: releaseId, deletedAt: null },
    select: { id: true }
  });
  if (!release) throw new ApiError(ERROR_CODES.NOT_FOUND, "更新记录不存在", 404);
  const userWhere = { status: "ACTIVE", deletedAt: null, isSystem: false };
  const [totalUsers, users, reads] = await Promise.all([
    prisma.user.count({ where: userWhere }),
    prisma.user.findMany({
      where: userWhere,
      select: { id: true, name: true, employeeNo: true, role: { select: { name: true } } },
      orderBy: { employeeNo: "asc" }
    }),
    prisma.appReleaseRead.findMany({
      where: { releaseId },
      select: { userId: true, readAt: true }
    })
  ]);
  const readMap = new Map(reads.map((r) => [r.userId, r.readAt.toISOString()]));
  const readers: ReleaseReadStats["readers"] = [];
  const nonReaders: ReleaseReadStats["nonReaders"] = [];
  for (const u of users) {
    const at = readMap.get(u.id);
    if (at) readers.push({ id: u.id, name: u.name, employeeNo: u.employeeNo, readAt: at });
    else nonReaders.push({ id: u.id, name: u.name, employeeNo: u.employeeNo, roleName: u.role.name });
  }
  return {
    totalUsers,
    readCount: readers.length,
    unreadCount: nonReaders.length,
    readRate: totalUsers > 0 ? Math.round((readers.length / totalUsers) * 1000) / 10 : 0,
    readers,
    nonReaders
  };
}
