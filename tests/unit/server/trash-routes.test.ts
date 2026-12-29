import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ApiError } from '@/server/http/api';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import type { RestoreItemInput, TrashPreflightItem } from '@/server/services/admin/trash';

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  getTrashList: vi.fn(),
  restoreRecord: vi.fn(),
  preflightTrashRestore: vi.fn(),
  restoreTrashItems: vi.fn(),
}));

vi.mock('@/server/auth/session', () => ({ requireSession: mocks.requireSession }));
vi.mock('@/server/services/admin/trash', () => ({
  getTrashList: mocks.getTrashList,
  restoreRecord: mocks.restoreRecord,
  preflightTrashRestore: mocks.preflightTrashRestore,
  restoreTrashItems: mocks.restoreTrashItems,
}));

import { POST as trashPOST } from '@/app/api/admin/trash/route';
import { POST as preflightPOST } from '@/app/api/admin/trash/preflight/route';
import { POST as restorePOST } from '@/app/api/admin/trash/restore/route';

const USER: SessionUser = {
  id: 'u-admin',
  employeeNo: 'admin',
  name: '管理员',
  email: 'admin@example.com',
  roleCode: 'ADMIN',
  permissions: [],
};

function post(url: string, body?: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe('回收站恢复相关路由', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSession.mockResolvedValue(USER);
    mocks.getTrashList.mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20, counts: {} });
    mocks.restoreRecord.mockResolvedValue({ restored: true, name: 'HT-100' });
    const samplePreflight: TrashPreflightItem = {
      entityType: 'Contract',
      id: 'c1',
      label: '合同（HT-100）',
      canRestore: true,
      conflicts: [],
    };
    mocks.preflightTrashRestore.mockResolvedValue({ results: [samplePreflight] });
    mocks.restoreTrashItems.mockImplementation(async (_user: SessionUser, items: RestoreItemInput[]) => ({
      succeeded: items.map((i) => ({ entityType: i.entityType, id: i.id, name: 'n' })),
      failed: [],
      succeededCount: items.length,
      failedCount: 0,
    }));
  });

  it('POST /api/admin/trash/preflight 兼容单对象与 { items } 并归一化为数组', async () => {
    const single = await preflightPOST(post('http://x/api/admin/trash/preflight', { entityType: 'Contract', id: 'c1' }));
    expect(single.status).toBe(200);
    const singleBody = await single.json();
    expect(singleBody).toEqual({ code: 0, data: expect.objectContaining({ results: expect.any(Array) }) });
    expect(mocks.preflightTrashRestore).toHaveBeenNthCalledWith(1, USER, [{ entityType: 'Contract', id: 'c1' }]);

    const items = [
      { entityType: 'Customer', id: 'cu1' },
      { entityType: 'Announcement', id: 'a1' },
    ];
    const batch = await preflightPOST(post('http://x/api/admin/trash/preflight', { items }));
    expect(batch.status).toBe(200);
    expect(mocks.preflightTrashRestore).toHaveBeenNthCalledWith(2, USER, items);
  });

  it('POST /api/admin/trash/preflight zod 拒绝非法入参，未登录 401，权限 403 原样映射', async () => {
    const badBodies: unknown[] = [
      {},
      { items: [] },
      { items: [{ entityType: 'Contract' }] },
      { entityType: '', id: 'c1' },
      { entityType: 'Contract', id: 'x'.repeat(65) },
      { items: Array.from({ length: 101 }, (_, i) => ({ entityType: 'Contract', id: `c${i}` })) },
    ];
    for (const bad of badBodies) {
      const res = await preflightPOST(post('http://x/api/admin/trash/preflight', bad));
      expect(res.status).toBe(400);
      expect((await res.json()).errorCode).toBe(ERROR_CODES.VALIDATION_FAILED);
    }
    expect(mocks.preflightTrashRestore).not.toHaveBeenCalled();

    mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401));
    expect(
      (await preflightPOST(post('http://x/api/admin/trash/preflight', { entityType: 'Contract', id: 'c1' }))).status
    ).toBe(401);

    mocks.preflightTrashRestore.mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, '无权恢复', 403));
    expect(
      (await preflightPOST(post('http://x/api/admin/trash/preflight', { entityType: 'Contract', id: 'c1' }))).status
    ).toBe(403);
  });

  it('POST /api/admin/trash/restore 放行 unifiedSocialCreditCode: null 并透传 overrides / restoreWithParent', async () => {
    const items = [
      {
        entityType: 'Customer',
        id: 'cu1',
        overrides: { unifiedSocialCreditCode: null },
      },
      {
        entityType: 'Contract',
        id: 'c1',
        overrides: { contractNo: '  HT-NEW  ' },
        restoreWithParent: true,
      },
    ];
    const res = await restorePOST(post('http://x/api/admin/trash/restore', { items }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ succeededCount: 2, failedCount: 0 });
    expect(mocks.restoreTrashItems).toHaveBeenCalledWith(USER, [
      { entityType: 'Customer', id: 'cu1', overrides: { unifiedSocialCreditCode: null } },
      { entityType: 'Contract', id: 'c1', overrides: { contractNo: 'HT-NEW' }, restoreWithParent: true },
    ]);

    const single = await restorePOST(
      post('http://x/api/admin/trash/restore', {
        entityType: 'Customer',
        id: 'cu2',
        overrides: { unifiedSocialCreditCode: '' },
      })
    );
    expect(single.status).toBe(200);
    expect(mocks.restoreTrashItems).toHaveBeenLastCalledWith(USER, [
      { entityType: 'Customer', id: 'cu2', overrides: { unifiedSocialCreditCode: '' } },
    ]);
  });

  it('POST /api/admin/trash/restore zod 拒绝非法 overrides 与超量 items', async () => {
    const badBodies: unknown[] = [
      { items: [] },
      { entityType: 'Customer', id: 'c1', overrides: { unifiedSocialCreditCode: 123 } },
      { entityType: 'Contract', id: 'c1', overrides: { contractNo: 'x'.repeat(51) } },
      { entityType: 'Contract', id: 'c1', restoreWithParent: 'yes' },
      { items: Array.from({ length: 101 }, (_, i) => ({ entityType: 'Contract', id: `c${i}` })) },
    ];
    for (const bad of badBodies) {
      const res = await restorePOST(post('http://x/api/admin/trash/restore', bad));
      expect(res.status).toBe(400);
    }
    expect(mocks.restoreTrashItems).not.toHaveBeenCalled();
  });

  it('旧 POST /api/admin/trash 保持 { entityType, id } → { restored, name } 兼容契约', async () => {
    const res = await trashPOST(post('http://x/api/admin/trash', { entityType: 'Customer', id: 'cu1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, data: { restored: true, name: 'HT-100' } });
    expect(mocks.restoreRecord).toHaveBeenCalledWith(USER, 'Customer', 'cu1');
    expect(mocks.restoreTrashItems).not.toHaveBeenCalled();

    expect((await trashPOST(post('http://x/api/admin/trash', { entityType: 'Customer' }))).status).toBe(400);
  });
});
