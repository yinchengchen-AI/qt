import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ERROR_CODES } from '@/lib/types/errors';
import {
  setRuntimePermissions,
  _resetRuntimePermissionsForTests,
  RESOURCE,
  ACTION,
} from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';

const mocks = vi.hoisted(() => {
  const cfg = { a: 90, p: 30 };
  return {
    cfg,
    count: vi.fn(async (_args: { where: Record<string, unknown> }) => 5),
    ensureConfigFresh: vi.fn(async () => {}),
    getConfig: vi.fn((key: string) =>
      key === 'message.archiveAfterReadDays'
        ? cfg.a
        : key === 'message.purgeDeletedAfterDays'
          ? cfg.p
          : 0
    ),
  };
});

vi.mock('@/server/db/prisma', () => ({
  prisma: { message: { count: mocks.count } },
}));
vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: mocks.ensureConfigFresh,
  getConfig: mocks.getConfig,
}));

import { getTrashRetentionRules } from '@/server/services/admin/trash';

const NOW = Date.UTC(2026, 11, 29, 8, 0, 0);
const DAY = 86_400_000;

function makeUser(roleCode: SessionUser['roleCode']): SessionUser {
  return {
    id: `u-${roleCode}`,
    employeeNo: `emp-${roleCode}`,
    name: roleCode,
    email: `${roleCode.toLowerCase()}@example.com`,
    roleCode,
    permissions: [],
  };
}

describe('消息留存规则预览', () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    mocks.cfg.a = 90;
    mocks.cfg.p = 30;
    mocks.count.mockReset();
    mocks.count.mockResolvedValue(7);
    mocks.ensureConfigFresh.mockClear();
    mocks.getConfig.mockClear();
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetRuntimePermissionsForTests();
  });

  it('按参数引擎天数计算并返回 5 项统计，权限为 SYSTEM_DATA.READ', async () => {
    setRuntimePermissions('OPS', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] },
    ]);
    const r = await getTrashRetentionRules(makeUser('OPS'));

    expect(r).toEqual({
      archiveAfterReadDays: 90,
      purgeDeletedAfterDays: 30,
      purgeNext7DaysCount: 7,
      overduePurgeCount: 7,
      archivePendingEstimate: 7,
    });
    expect(mocks.ensureConfigFresh).toHaveBeenCalledTimes(1);
    expect(mocks.getConfig).toHaveBeenCalledTimes(2);
    expect(mocks.getConfig).toHaveBeenCalledWith('message.archiveAfterReadDays');
    expect(mocks.getConfig).toHaveBeenCalledWith('message.purgeDeletedAfterDays');
    expect(mocks.count).toHaveBeenCalledTimes(3);
    expect(mocks.count).toHaveBeenNthCalledWith(1, {
      where: {
        deletedAt: {
          not: null,
          gt: new Date(NOW - 30 * DAY),
          lte: new Date(NOW - 23 * DAY),
        },
      },
    });
    expect(mocks.count).toHaveBeenNthCalledWith(2, {
      where: { deletedAt: { not: null, lte: new Date(NOW - 30 * DAY) } },
    });
    expect(mocks.count).toHaveBeenNthCalledWith(3, {
      where: {
        readAt: { not: null, lte: new Date(NOW - 90 * DAY) },
        deletedAt: null,
      },
    });
  });

  it('三个 count 结果分别映射到对应统计字段并返回当前配置天数', async () => {
    mocks.cfg.a = 60;
    mocks.cfg.p = 45;
    mocks.count
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(11)
      .mockResolvedValueOnce(19);

    const r = await getTrashRetentionRules(makeUser('ADMIN'));

    expect(r).toEqual({
      archiveAfterReadDays: 60,
      purgeDeletedAfterDays: 45,
      purgeNext7DaysCount: 3,
      overduePurgeCount: 11,
      archivePendingEstimate: 19,
    });
    expect(mocks.count).toHaveBeenCalledTimes(3);
  });

  it.each([5, 7])(
    'p=%i（p <= 7）时未来 7 天统计只含 gt 下界、不含 lte 上界',
    async (p) => {
      mocks.cfg.p = p;
      mocks.count.mockResolvedValue(2);

      const r = await getTrashRetentionRules(makeUser('ADMIN'));

      expect(r.purgeDeletedAfterDays).toBe(p);
      expect(mocks.count).toHaveBeenCalledTimes(3);
      const firstArg = mocks.count.mock.calls[0]?.[0];
      const deletedAt = firstArg?.where.deletedAt as Record<string, unknown>;
      expect(deletedAt).toEqual({
        not: null,
        gt: new Date(NOW - p * DAY),
      });
      expect(deletedAt).not.toHaveProperty('lte');
    }
  );

  it('无 SYSTEM_DATA.READ 时先拒绝且不读配置/统计，授权非 ADMIN 后可读', async () => {
    await expect(getTrashRetentionRules(makeUser('SALES'))).rejects.toMatchObject({
      status: 403,
      errorCode: ERROR_CODES.FORBIDDEN,
    });
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.ensureConfigFresh).not.toHaveBeenCalled();

    setRuntimePermissions('SALES', [
      { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] },
    ]);
    await expect(getTrashRetentionRules(makeUser('SALES'))).resolves.toMatchObject({
      archiveAfterReadDays: 90,
      purgeDeletedAfterDays: 30,
    });
    expect(mocks.count).toHaveBeenCalledTimes(3);
  });
});
