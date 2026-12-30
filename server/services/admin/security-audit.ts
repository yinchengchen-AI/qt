// 安全审计 service：认证统计卡片、失败工号 / 来源 IP Top 20 排行、当前锁定账号与一键解锁
// 权限沿用 OPERATION_LOG（READ 查询 / UPDATE 解锁），不硬编码角色。
import { prisma } from '@/server/db/prisma';
import { audit } from '@/server/audit';
import { clearUserFails, clearIpFails } from '@/server/auth/login-rate-limit';
import { requirePermission } from '@/server/auth/permissions';
import { RESOURCE, ACTION } from '@/lib/shared/permissions';
import { ApiError } from '@/server/http/api';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';

export type SecuritySummary = {
  stats: {
    loginSuccess: number;
    loginFail: number;
    loginLocked: number;
    rateLimited: number;
  };
  topEmployees: Array<{
    employeeNo: string;
    userName: string | null;
    failCount: number;
    ipCount: number;
    lastAt: string;
  }>;
  topIps: Array<{
    ip: string;
    failCount: number;
    employeeCount: number;
    firstAt: string;
    lastAt: string;
    multiAccountSuspect: boolean;
  }>;
  lockedUsers: Array<{
    userId: string;
    employeeNo: string;
    name: string;
    roleName: string;
    departmentName: string | null;
    failedLoginCount: number;
    lockedUntil: string;
    remainingMinutes: number;
    lastFailIp: string | null;
  }>;
};

const STATS_ACTIONS = ['LOGIN_SUCCESS', 'LOGIN_FAIL', 'LOGIN_LOCKED', 'LOGIN_RATE_LIMITED'] as const;
const FAIL_ACTIONS = ['LOGIN_FAIL', 'LOGIN_LOCKED', 'LOGIN_RATE_LIMITED'] as const;
const ANONYMOUS_EMP = 'anonymous';
const UNKNOWN_IP = '未知来源';
const TOP_LIMIT = 20;

export async function getSecuritySummary(
  user: SessionUser,
  params: { from: Date; to: Date },
): Promise<SecuritySummary> {
  requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.READ);
  const range = { at: { gte: params.from, lte: params.to } };

  const grouped = await prisma.operationLog.groupBy({
    by: ['action'],
    where: {
      entity: 'Auth',
      action: { in: [...STATS_ACTIONS] },
      ...range,
    },
    _count: { _all: true },
  });
  const stats = { loginSuccess: 0, loginFail: 0, loginLocked: 0, rateLimited: 0 };
  for (const row of grouped) {
    switch (row.action) {
      case 'LOGIN_SUCCESS':
        stats.loginSuccess += row._count._all;
        break;
      case 'LOGIN_FAIL':
        stats.loginFail += row._count._all;
        break;
      case 'LOGIN_LOCKED':
        stats.loginLocked += row._count._all;
        break;
      case 'LOGIN_RATE_LIMITED':
        stats.rateLimited += row._count._all;
        break;
    }
  }

  const failLogs = await prisma.operationLog.findMany({
    where: {
      entity: 'Auth',
      action: { in: [...FAIL_ACTIONS] },
      ...range,
    },
    select: { entityId: true, ip: true, at: true },
    orderBy: { at: 'desc' },
    take: 20000,
  });

  const empMap = new Map<string, { failCount: number; ips: Set<string>; lastAt: Date }>();
  const ipMap = new Map<string, { failCount: number; emps: Set<string>; firstAt: Date; lastAt: Date }>();
  for (const row of failLogs) {
    const empKey = row.entityId || ANONYMOUS_EMP;
    const ipKey = row.ip || UNKNOWN_IP;
    const at = row.at;

    const empEntry = empMap.get(empKey);
    if (empEntry) {
      empEntry.failCount += 1;
      if (row.ip) empEntry.ips.add(row.ip);
      if (at.getTime() > empEntry.lastAt.getTime()) empEntry.lastAt = at;
    } else {
      empMap.set(empKey, {
        failCount: 1,
        ips: new Set(row.ip ? [row.ip] : []),
        lastAt: at,
      });
    }

    const ipEntry = ipMap.get(ipKey);
    if (ipEntry) {
      ipEntry.failCount += 1;
      ipEntry.emps.add(empKey);
      if (at.getTime() < ipEntry.firstAt.getTime()) ipEntry.firstAt = at;
      if (at.getTime() > ipEntry.lastAt.getTime()) ipEntry.lastAt = at;
    } else {
      ipMap.set(ipKey, {
        failCount: 1,
        emps: new Set([empKey]),
        firstAt: at,
        lastAt: at,
      });
    }
  }

  const topEmpEntries = Array.from(empMap.entries())
    .sort((a, b) =>
      b[1].failCount - a[1].failCount ||
      b[1].lastAt.getTime() - a[1].lastAt.getTime() ||
      a[0].localeCompare(b[0]),
    )
    .slice(0, TOP_LIMIT);
  const topIpEntries = Array.from(ipMap.entries())
    .sort((a, b) =>
      b[1].failCount - a[1].failCount ||
      b[1].lastAt.getTime() - a[1].lastAt.getTime() ||
      a[0].localeCompare(b[0]),
    )
    .slice(0, TOP_LIMIT);

  const codes = topEmpEntries.map(([key]) => key).filter((key) => key !== ANONYMOUS_EMP);
  const userNameMap = new Map<string, string>();
  if (codes.length > 0) {
    const namedUsers = await prisma.user.findMany({
      where: { employeeNo: { in: codes } },
      select: { employeeNo: true, name: true },
    });
    for (const u of namedUsers) userNameMap.set(u.employeeNo, u.name);
  }

  const topEmployees = topEmpEntries.map(([employeeNo, agg]) => ({
    employeeNo,
    userName: userNameMap.get(employeeNo) ?? null,
    failCount: agg.failCount,
    ipCount: agg.ips.size,
    lastAt: agg.lastAt.toISOString(),
  }));
  const topIps = topIpEntries.map(([ip, agg]) => ({
    ip,
    failCount: agg.failCount,
    employeeCount: agg.emps.size,
    firstAt: agg.firstAt.toISOString(),
    lastAt: agg.lastAt.toISOString(),
    multiAccountSuspect: agg.emps.size >= 3,
  }));

  const locked = await prisma.user.findMany({
    where: { lockedUntil: { gt: new Date() }, deletedAt: null },
    select: {
      id: true,
      employeeNo: true,
      name: true,
      failedLoginCount: true,
      lockedUntil: true,
      role: { select: { name: true } },
      department: { select: { name: true } },
    },
  });

  const lastFailIpMap = new Map<string, string>();
  if (locked.length > 0) {
    const recentFailIps = await prisma.operationLog.findMany({
      where: {
        entity: 'Auth',
        action: 'LOGIN_FAIL',
        entityId: { in: locked.map((u) => u.employeeNo) },
      },
      orderBy: { at: 'desc' },
      select: { entityId: true, ip: true },
      take: 2000,
    });
    for (const row of recentFailIps) {
      if (row.ip && !lastFailIpMap.has(row.entityId)) {
        lastFailIpMap.set(row.entityId, row.ip);
      }
    }
  }

  const lockedUsers = locked.flatMap((u) => {
    if (!u.lockedUntil) return [];
    const lockedUntil = u.lockedUntil;
    return [{
      userId: u.id,
      employeeNo: u.employeeNo,
      name: u.name,
      roleName: u.role?.name ?? '',
      departmentName: u.department?.name ?? null,
      failedLoginCount: u.failedLoginCount,
      lockedUntil: lockedUntil.toISOString(),
      remainingMinutes: Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60000)),
      lastFailIp: lastFailIpMap.get(u.employeeNo) ?? null,
    }];
  });

  return { stats, topEmployees, topIps, lockedUsers };
}

export async function unlockAccount(
  user: SessionUser,
  params: { userId: string; clearIpLimit?: boolean },
): Promise<{ unlocked: true }> {
  requirePermission(user.roleCode, RESOURCE.OPERATION_LOG, ACTION.UPDATE);
  const target = await prisma.user.findFirst({ where: { id: params.userId } });
  if (!target) throw new ApiError(ERROR_CODES.NOT_FOUND, '账号不存在', 404);

  let ip: string | null = null;
  if (params.clearIpLimit !== false) {
    const lastFail = await prisma.operationLog.findFirst({
      where: {
        entity: 'Auth',
        action: { in: [...FAIL_ACTIONS] },
        OR: [{ entityId: target.employeeNo }, { actorId: target.id }],
      },
      orderBy: { at: 'desc' },
      select: { ip: true },
    });
    ip = lastFail?.ip ?? null;
  }

  await clearUserFails(target.id);
  if (ip) clearIpFails(ip);

  await audit(prisma, {
    actorId: user.id,
    action: 'ACCOUNT_UNLOCK',
    entity: 'User',
    entityId: target.id,
    before: { status: 'locked_or_requested' },
    after: { unlockedByAdmin: true, clearedIp: ip ?? null },
  });

  return { unlocked: true };
}
