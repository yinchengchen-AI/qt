import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async (_tx: unknown, _input: { action?: string; after?: Record<string, unknown> }) => ({})),
  findFirst: vi.fn(),
  update: vi.fn(),
  rootFindFirst: vi.fn(),
  contractCount: vi.fn(),
}));

vi.mock('@/server/audit', () => ({ audit: mocks.audit }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    customer: { findFirst: mocks.rootFindFirst },
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        customer: { findFirst: mocks.findFirst, update: mocks.update },
        contract: { count: mocks.contractCount },
      }),
    ),
  },
}));

import { softDelete } from '@/server/services/soft-delete';
import { softDeleteCustomer } from '@/server/services/customer/crud';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';

type MockTx = {
  customer: { findFirst: typeof mocks.findFirst; update: typeof mocks.update };
};
const asMockTx = (tx: unknown): MockTx => tx as MockTx;

describe('softDelete 删除原因与级联统计', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirst.mockResolvedValue({ id: 'c-1', deletedAt: null });
    mocks.update.mockImplementation(async (args: { data: { deletedAt: Date } }) => ({
      id: 'c-1',
      deletedAt: args.data.deletedAt,
    }));
    mocks.rootFindFirst.mockResolvedValue({ id: 'c-1' });
    mocks.contractCount.mockResolvedValue(0);
  });

  it('把 reason 和 cascadeInTx 统计写入 audit 的 after', async () => {
    const actor = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
    const res = await softDelete(actor, {
      entity: 'Customer',
      id: 'c-1',
      reason: '客户注销重复建档',
      findInTx: (tx, id) => asMockTx(tx).customer.findFirst({ where: { id } }),
      updateInTx: (tx, id, deletedAt) =>
        asMockTx(tx).customer.update({ where: { id }, data: { deletedAt } }),
      preDeleteCheck: async () => {},
      cascadeInTx: async () => ({ cascadedAttachments: 2 }),
      audit: { actorId: actor.id, before: { deletedAt: null } },
    });
    expect(res.id).toBe('c-1');
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const payload = mocks.audit.mock.calls[0]![1] as { after: Record<string, unknown> };
    expect(payload.after).toMatchObject({
      deleted: true,
      reason: '客户注销重复建档',
      cascadedAttachments: 2,
    });
  });

  it('未传 reason 和 cascadeInTx 时 after.reason 落为 null', async () => {
    const actor = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
    await softDelete(actor, {
      entity: 'Customer',
      id: 'c-1',
      findInTx: (tx, id) => asMockTx(tx).customer.findFirst({ where: { id } }),
      updateInTx: (tx, id, deletedAt) =>
        asMockTx(tx).customer.update({ where: { id }, data: { deletedAt } }),
      preDeleteCheck: async () => {},
      audit: { actorId: actor.id, before: { deletedAt: null } },
    });
    const payload = mocks.audit.mock.calls[0]![1] as { after: Record<string, unknown> };
    expect(payload.after).toEqual({ deleted: true, reason: null });
  });

  it('cascadeInTx 在 updateInTx 之后、audit 之前执行并收到同一 tx 与 deletedAt', async () => {
    const actor = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
    const order: string[] = [];
    let updatedTx: unknown;
    let updatedAt: Date | undefined;
    mocks.audit.mockImplementationOnce(async () => {
      order.push('audit');
      return {};
    });

    const res = await softDelete(actor, {
      entity: 'Customer',
      id: 'c-1',
      reason: '归档清理',
      findInTx: (tx, id) => asMockTx(tx).customer.findFirst({ where: { id } }),
      updateInTx: async (tx, id, deletedAt) => {
        order.push('update');
        updatedTx = tx;
        updatedAt = deletedAt;
        return asMockTx(tx).customer.update({ where: { id }, data: { deletedAt } });
      },
      preDeleteCheck: async () => {},
      cascadeInTx: async (tx, deletedAt) => {
        order.push('cascade');
        expect(tx).toBe(updatedTx);
        expect(deletedAt).toBe(updatedAt);
        return { cascadedDraftInvoices: 3 };
      },
      audit: { actorId: actor.id, before: { deletedAt: null } },
    });

    expect(order).toEqual(['update', 'cascade', 'audit']);
    expect(res.deletedAt).toBe(updatedAt);
    const payload = mocks.audit.mock.calls[0]![1] as { after: Record<string, unknown> };
    expect(payload.after).toEqual({
      deleted: true,
      reason: '归档清理',
      cascadedDraftInvoices: 3,
    });
  });

  it('softDeleteCustomer 透传可选 reason，未传时审计落 null', async () => {
    const actor = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
    await softDeleteCustomer(actor, 'c-1', { reason: '客户注销' });
    const first = mocks.audit.mock.calls[0]![1] as {
      action: string;
      after: Record<string, unknown>;
    };
    expect(first.action).toBe('CUSTOMER_SOFT_DELETE');
    expect(first.after).toEqual({ deleted: true, reason: '客户注销' });

    await softDeleteCustomer(actor, 'c-1');
    const second = mocks.audit.mock.calls[1]![1] as { after: Record<string, unknown> };
    expect(second.after).toEqual({ deleted: true, reason: null });
  });

  it('softDeleteCustomer 保持 ACTIVE 合同禁删守门', async () => {
    const actor = { id: 'admin-1', roleCode: 'ADMIN' } as unknown as SessionUser;
    mocks.contractCount.mockResolvedValue(1);
    await expect(
      softDeleteCustomer(actor, 'c-1', { reason: '客户注销' }),
    ).rejects.toMatchObject({
      errorCode: ERROR_CODES.ENTITY_IMMUTABLE,
      status: 403,
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
