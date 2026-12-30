import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ACTION, RESOURCE, _resetRuntimePermissionsForTests, setRuntimePermissions } from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';

const mocks = vi.hoisted(() => ({
  groupBy: vi.fn(async (_args?: unknown) => [] as Array<{ action?: string; _count: { _all: number } }>),
  logFindMany: vi.fn(async (_args?: unknown) => [] as Array<Record<string, unknown>>),
  logFindFirst: vi.fn(async (_args?: unknown) => ({ ip: '1.2.3.4' }) as { ip: string } | null),
  userFindMany: vi.fn(async (_args?: unknown) => [] as Array<Record<string, unknown>>),
  userFindFirst: vi.fn(async (_args?: unknown) => ({ id: 'u-target', employeeNo: 'E009' }) as { id: string; employeeNo: string } | null),
  audit: vi.fn(async (_prisma?: unknown, _input?: unknown) => ({})),
  clearUserFails: vi.fn(async (_userId?: string) => {}),
  clearIpFails: vi.fn((_ip?: string) => {}),
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    operationLog: { groupBy: mocks.groupBy, findMany: mocks.logFindMany, findFirst: mocks.logFindFirst },
    user: { findMany: mocks.userFindMany, findFirst: mocks.userFindFirst },
  },
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/auth/login-rate-limit', () => ({ clearUserFails: mocks.clearUserFails, clearIpFails: mocks.clearIpFails }));

import { getSecuritySummary, unlockAccount } from '@/server/services/admin/security-audit';

const ADMIN = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
const SALES = { id: 's-1', roleCode: 'SALES' } as unknown as SessionUser;
const RANGE = { from: new Date('2026-12-22T00:00:00.000Z'), to: new Date('2026-12-29T00:00:00.000Z') };

function whereOf(args: unknown): Record<string, unknown> {
  return ((args as { where?: Record<string, unknown> } | undefined)?.where) ?? {};
}

describe('安全审计与账号解锁', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    // mockReset 清空 Once 队列后重设默认实现，避免跨用例残留
    mocks.groupBy.mockReset().mockResolvedValue([]);
    mocks.logFindMany.mockReset().mockResolvedValue([]);
    mocks.logFindFirst.mockReset().mockResolvedValue({ ip: '1.2.3.4' });
    mocks.userFindMany.mockReset().mockResolvedValue([]);
    mocks.userFindFirst.mockReset().mockResolvedValue({ id: 'u-target', employeeNo: 'E009' });
    mocks.audit.mockReset().mockResolvedValue({});
    mocks.clearUserFails.mockReset().mockResolvedValue(undefined);
    mocks.clearIpFails.mockReset();
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it('统计卡片按 4 类 action 聚合，SALES 无权限 403', async () => {
    mocks.groupBy.mockResolvedValueOnce([
      { action: 'LOGIN_SUCCESS', _count: { _all: 10 } },
      { action: 'LOGIN_FAIL', _count: { _all: 4 } },
      { action: 'LOGIN_LOCKED', _count: { _all: 2 } },
      { action: 'LOGIN_RATE_LIMITED', _count: { _all: 1 } },
    ]);
    const r = await getSecuritySummary(ADMIN, RANGE);
    expect(r.stats).toEqual({ loginSuccess: 10, loginFail: 4, loginLocked: 2, rateLimited: 1 });
    expect(mocks.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['action'],
      where: expect.objectContaining({
        entity: 'Auth',
        action: { in: ['LOGIN_SUCCESS', 'LOGIN_FAIL', 'LOGIN_LOCKED', 'LOGIN_RATE_LIMITED'] },
        at: { gte: RANGE.from, lte: RANGE.to },
      }),
      _count: { _all: true },
    }));

    await expect(getSecuritySummary(SALES, { from: new Date(), to: new Date() })).rejects.toMatchObject({ status: 403 });
    // SALES 在权限校验行即抛错，不会触发第二次 groupBy 或失败明细查询（调用次数仍为 ADMIN 一次的量）
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);
    expect(mocks.logFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.logFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 20000 }));
  });

  it('非 ADMIN 角色通过 setRuntimePermissions 授予 OPERATION_LOG.READ 后可读，READ 与 UPDATE 粒度隔离', async () => {
    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    mocks.groupBy.mockResolvedValueOnce([{ action: 'LOGIN_FAIL', _count: { _all: 7 } }]);

    const summary = await getSecuritySummary(SALES, RANGE);
    expect(summary.stats).toEqual({ loginSuccess: 0, loginFail: 7, loginLocked: 0, rateLimited: 0 });
    expect(summary.lockedUsers).toEqual([]);
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);

    // 仅有 READ 权限不能调用需要 UPDATE 的解锁
    await expect(unlockAccount(SALES, { userId: 'u-target' })).rejects.toMatchObject({ status: 403 });
    expect(mocks.userFindFirst).not.toHaveBeenCalled();
    expect(mocks.clearUserFails).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();

    // 反向验证：仅有 UPDATE 权限可解锁，但不能读取 summary
    setRuntimePermissions('FINANCE', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.UPDATE] }]);
    const finance = { id: 'f-1', roleCode: 'FINANCE' } as unknown as SessionUser;
    await expect(getSecuritySummary(finance, RANGE)).rejects.toMatchObject({ status: 403 });
    await expect(unlockAccount(finance, { userId: 'u-target' })).resolves.toEqual({ unlocked: true });
    expect(mocks.clearUserFails).toHaveBeenCalledWith('u-target');
  });

  it('unlockAccount 清理用户锁定与最近失败 IP 限速并写审计', async () => {
    const res = await unlockAccount(ADMIN, { userId: 'u-target', clearIpLimit: true });
    expect(res).toEqual({ unlocked: true });
    expect(mocks.clearUserFails).toHaveBeenCalledWith('u-target');
    expect(mocks.clearUserFails).toHaveBeenCalledTimes(1);
    expect(mocks.clearIpFails).toHaveBeenCalledWith('1.2.3.4');
    expect(mocks.clearIpFails).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      actorId: 'admin-1',
      action: 'ACCOUNT_UNLOCK',
      entity: 'User',
      entityId: 'u-target',
      before: { status: 'locked_or_requested' },
      after: { unlockedByAdmin: true, clearedIp: '1.2.3.4' },
    }));
    expect(mocks.logFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        entity: 'Auth',
        action: { in: ['LOGIN_FAIL', 'LOGIN_LOCKED', 'LOGIN_RATE_LIMITED'] },
        OR: [{ entityId: 'E009' }, { actorId: 'u-target' }],
      }),
      orderBy: { at: 'desc' },
    }));
  });

  it('unlockAccount clearIpLimit 为 false 时不查最近失败 IP、不调 clearIpFails，仍解锁用户并写审计', async () => {
    const res = await unlockAccount(ADMIN, { userId: 'u-target', clearIpLimit: false });
    expect(res).toEqual({ unlocked: true });
    expect(mocks.logFindFirst).not.toHaveBeenCalled();
    expect(mocks.clearIpFails).not.toHaveBeenCalled();
    expect(mocks.clearUserFails).toHaveBeenCalledWith('u-target');
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      action: 'ACCOUNT_UNLOCK',
      entityId: 'u-target',
      after: { unlockedByAdmin: true, clearedIp: null },
    }));
  });

  it('unlockAccount 默认清理 IP 限速，但最近失败记录无 IP 时不调用 clearIpFails', async () => {
    mocks.logFindFirst.mockResolvedValueOnce({ ip: '' } as { ip: string });
    await expect(unlockAccount(ADMIN, { userId: 'u-target' })).resolves.toEqual({ unlocked: true });
    expect(mocks.logFindFirst).toHaveBeenCalledTimes(1);
    expect(mocks.clearUserFails).toHaveBeenCalledWith('u-target');
    expect(mocks.clearIpFails).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      after: { unlockedByAdmin: true, clearedIp: '' },
    }));

    mocks.logFindFirst.mockResolvedValueOnce(null);
    await expect(unlockAccount(ADMIN, { userId: 'u-target' })).resolves.toEqual({ unlocked: true });
    expect(mocks.clearUserFails).toHaveBeenCalledTimes(2);
    expect(mocks.clearIpFails).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      after: { unlockedByAdmin: true, clearedIp: null },
    }));
  });

  it('unlockAccount 目标账号不存在时抛 404，不清理限速也不写审计', async () => {
    mocks.userFindFirst.mockResolvedValueOnce(null);
    await expect(unlockAccount(ADMIN, { userId: 'missing-id' })).rejects.toMatchObject({ status: 404 });
    expect(mocks.userFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'missing-id' } }));
    expect(mocks.logFindFirst).not.toHaveBeenCalled();
    expect(mocks.clearUserFails).not.toHaveBeenCalled();
    expect(mocks.clearIpFails).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('topEmployees / topIps 按失败次数聚合排序，区分 anonymous、未知来源与 multiAccountSuspect', async () => {
    const t1 = new Date('2026-12-28T10:00:00.000Z');
    const t2 = new Date('2026-12-28T11:00:00.000Z');
    const t3 = new Date('2026-12-28T12:00:00.000Z');
    const t4 = new Date('2026-12-28T13:00:00.000Z');
    // 模拟 Prisma at desc 返回的失败明细（实体为 Auth，action 为三类失败动作）
    mocks.logFindMany.mockResolvedValueOnce([
      { entityId: 'E001', ip: '10.0.0.1', at: t4 },
      { entityId: 'E002', ip: '10.0.0.1', at: t3 },
      { entityId: '', ip: null, at: t3 },
      { entityId: 'E001', ip: '10.0.0.2', at: t2 },
      { entityId: 'E003', ip: '10.0.0.1', at: t2 },
      { entityId: 'E001', ip: '10.0.0.1', at: t1 },
      { entityId: 'E002', ip: '10.0.0.1', at: t2 },
    ]);
    mocks.userFindMany.mockImplementation(async (args) => {
      if ('employeeNo' in whereOf(args)) {
        return [{ employeeNo: 'E001', name: '张三' }, { employeeNo: 'E002', name: '李四' }];
      }
      return [];
    });

    const r = await getSecuritySummary(ADMIN, RANGE);
    expect(mocks.logFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.logFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        entity: 'Auth',
        action: { in: ['LOGIN_FAIL', 'LOGIN_LOCKED', 'LOGIN_RATE_LIMITED'] },
        at: { gte: RANGE.from, lte: RANGE.to },
      }),
      orderBy: { at: 'desc' },
      take: 20000,
    }));

    expect(r.topEmployees).toHaveLength(4);
    expect(r.topEmployees[0]).toEqual({
      employeeNo: 'E001', userName: '张三', failCount: 3, ipCount: 2, lastAt: t4.toISOString(),
    });
    expect(r.topEmployees[1]).toEqual({
      employeeNo: 'E002', userName: '李四', failCount: 2, ipCount: 1, lastAt: t3.toISOString(),
    });
    expect(r.topEmployees.slice(2)).toEqual(expect.arrayContaining([
      { employeeNo: 'anonymous', userName: null, failCount: 1, ipCount: 0, lastAt: t3.toISOString() },
      { employeeNo: 'E003', userName: null, failCount: 1, ipCount: 1, lastAt: t2.toISOString() },
    ]));

    // 查姓名时排除 anonymous；无锁定账号时不再查 lastFailIp
    const nameLookupCalls = mocks.userFindMany.mock.calls.filter((c) => 'employeeNo' in whereOf(c[0]));
    expect(nameLookupCalls).toHaveLength(1);
    expect(nameLookupCalls[0]?.[0]).toEqual(expect.objectContaining({
      where: { employeeNo: { in: ['E001', 'E002', 'E003'] } },
      select: { employeeNo: true, name: true },
    }));

    expect(r.topIps).toHaveLength(3);
    expect(r.topIps[0]).toEqual({
      ip: '10.0.0.1',
      failCount: 5,
      employeeCount: 3,
      firstAt: t1.toISOString(),
      lastAt: t4.toISOString(),
      multiAccountSuspect: true,
    });
    expect(r.topIps.slice(1)).toEqual(expect.arrayContaining([
      {
        ip: '10.0.0.2',
        failCount: 1,
        employeeCount: 1,
        firstAt: t2.toISOString(),
        lastAt: t2.toISOString(),
        multiAccountSuspect: false,
      },
      {
        ip: '未知来源',
        failCount: 1,
        employeeCount: 1,
        firstAt: t3.toISOString(),
        lastAt: t3.toISOString(),
        multiAccountSuspect: false,
      },
    ]));
    expect(r.lockedUsers).toEqual([]);
  });

  it('同一 IP 恰好 2 个不同工号时不标记多账号嫌疑（>=3 阈值下边界）', async () => {
    const t1 = new Date('2026-12-28T10:00:00.000Z');
    const t2 = new Date('2026-12-28T11:00:00.000Z');
    mocks.logFindMany.mockResolvedValueOnce([
      { entityId: 'E001', ip: '10.0.1.2', at: t2 },
      { entityId: 'E002', ip: '10.0.1.2', at: t1 },
    ]);

    const r = await getSecuritySummary(ADMIN, RANGE);

    expect(r.topIps).toEqual([
      {
        ip: '10.0.1.2',
        failCount: 2,
        employeeCount: 2,
        firstAt: t1.toISOString(),
        lastAt: t2.toISOString(),
        multiAccountSuspect: false,
      },
    ]);
  });

  it('Top 20 截断排行榜；只有 anonymous 时跳过姓名查询；无失败明细时直接返回空排行', async () => {
    const base = Date.parse('2026-12-28T00:00:00.000Z');
    const rows: Array<Record<string, unknown>> = [];
    for (let n = 25; n >= 1; n--) {
      const code = `E${String(n).padStart(2, '0')}`;
      for (let k = 0; k < n; k++) {
        rows.push({ entityId: code, ip: `172.16.0.${n}`, at: new Date(base - k * 60_000) });
      }
    }
    mocks.logFindMany.mockResolvedValueOnce(rows);
    mocks.userFindMany.mockImplementation(async (args) => {
      if ('employeeNo' in whereOf(args)) {
        return [{ employeeNo: 'E25', name: '王二十五' }];
      }
      return [];
    });

    const r = await getSecuritySummary(ADMIN, RANGE);
    expect(r.topEmployees).toHaveLength(20);
    expect(r.topEmployees[0]?.employeeNo).toBe('E25');
    expect(r.topEmployees[0]?.userName).toBe('王二十五');
    expect(r.topEmployees[0]?.failCount).toBe(25);
    expect(r.topEmployees[19]?.employeeNo).toBe('E06');
    expect(r.topEmployees[19]?.failCount).toBe(6);
    expect(r.topEmployees.some((e) => e.employeeNo === 'E05')).toBe(false);
    expect(r.topIps).toHaveLength(20);
    expect(r.topIps[0]?.ip).toBe('172.16.0.25');

    // 只有 anonymous 有失败时，不发起按工号查姓名
    mocks.logFindMany.mockReset();
    mocks.logFindMany.mockResolvedValueOnce([
      { entityId: '', ip: null, at: new Date('2026-12-28T10:00:00.000Z') },
    ]);
    mocks.userFindMany.mockClear();
    const onlyAnon = await getSecuritySummary(ADMIN, RANGE);
    expect(onlyAnon.topEmployees).toHaveLength(1);
    expect(onlyAnon.topEmployees[0]?.employeeNo).toBe('anonymous');
    expect(onlyAnon.topEmployees[0]?.userName).toBeNull();
    expect(mocks.userFindMany).toHaveBeenCalledTimes(1); // 仅 lockedUsers 查询
    expect(mocks.logFindMany).toHaveBeenCalledTimes(1); // 仅失败明细查询，无 lastFailIp 查询
  });

  it('lockedUsers 返回剩余分钟、角色部门与批量查询的最近非空失败 IP', async () => {
    const lockedUntil1 = new Date(Date.now() + 90_000);
    const lockedUntil2 = new Date(Date.now() - 60_000); // 模拟查询后刚好过期，仍兜底最少 1 分钟
    mocks.userFindMany.mockImplementation(async (args) => {
      if ('lockedUntil' in whereOf(args)) {
        return [
          {
            id: 'u1',
            employeeNo: 'E101',
            name: '甲',
            failedLoginCount: 5,
            lockedUntil: lockedUntil1,
            role: { name: '销售经理' },
            department: { name: '销售一部' },
          },
          {
            id: 'u2',
            employeeNo: 'E102',
            name: '乙',
            failedLoginCount: 3,
            lockedUntil: lockedUntil2,
            role: { name: '财务' },
            department: null,
          },
        ];
      }
      throw new Error('不应查询非锁定账号');
    });
    mocks.logFindMany.mockImplementation(async (args) => {
      const where = whereOf(args);
      if (where.action === 'LOGIN_FAIL') {
        return [
          { entityId: 'E101', ip: null },
          { entityId: 'E101', ip: '9.9.9.9' },
          { entityId: 'E101', ip: '8.8.8.8' },
          { entityId: 'E999', ip: '7.7.7.7' },
        ];
      }
      return [];
    });

    const r = await getSecuritySummary(ADMIN, RANGE);
    expect(mocks.userFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.userFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        deletedAt: null,
        lockedUntil: expect.objectContaining({ gt: expect.any(Date) }),
      }),
    }));
    expect(mocks.logFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.logFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        entity: 'Auth',
        action: 'LOGIN_FAIL',
        entityId: { in: ['E101', 'E102'] },
      }),
      orderBy: { at: 'desc' },
      take: 2000,
    }));
    expect(r.lockedUsers).toEqual([
      {
        userId: 'u1',
        employeeNo: 'E101',
        name: '甲',
        roleName: '销售经理',
        departmentName: '销售一部',
        failedLoginCount: 5,
        lockedUntil: lockedUntil1.toISOString(),
        remainingMinutes: 2,
        lastFailIp: '9.9.9.9',
      },
      {
        userId: 'u2',
        employeeNo: 'E102',
        name: '乙',
        roleName: '财务',
        departmentName: null,
        failedLoginCount: 3,
        lockedUntil: lockedUntil2.toISOString(),
        remainingMinutes: 1,
        lastFailIp: null,
      },
    ]);
  });
});
