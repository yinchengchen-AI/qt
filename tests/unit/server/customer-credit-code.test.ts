import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const tx = {
    customer: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    $queryRaw: vi.fn(async () => []),
  };
  return {
    tx,
    rlsTransaction: vi.fn(),
    transaction: vi.fn(),
    nextBusinessNo: vi.fn(),
    requirePermission: vi.fn(),
    audit: vi.fn(async () => ({})),
    existing: { id: 'cust-1', ownerUserId: 'admin-1', deletedAt: null } as {
      id: string;
      ownerUserId: string | null;
      deletedAt: Date | null;
    } | null,
    creditCodeDup: null as { name: string } | null,
  };
});

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));
vi.mock('@/server/db/rls', () => ({
  rlsTransaction: mocks.rlsTransaction,
}));
vi.mock('@/server/db/sequence', () => ({
  nextBusinessNo: mocks.nextBusinessNo,
}));
vi.mock('@/server/auth/permissions', () => ({
  requirePermission: mocks.requirePermission,
}));
vi.mock('@/server/audit', () => ({ audit: mocks.audit }));

import { createCustomer, updateCustomer } from '@/server/services/customer/crud';
import { ERROR_CODES } from '@/lib/types/errors';
import type { SessionUser } from '@/lib/types/session';
import type { CustomerCreateInput } from '@/lib/validators/customer';

const admin = {
  id: 'admin-1',
  employeeNo: 'A001',
  name: 'Admin',
  email: 'admin@example.com',
  roleCode: 'ADMIN',
  permissions: [],
} as SessionUser;

const baseCreateInput: CustomerCreateInput = {
  name: '测试客户有限公司',
  customerType: 'ENTERPRISE',
  province: '浙江省',
  city: '杭州市',
  contactPhone: '13800000000',
};

beforeEach(() => {
  mocks.tx.customer.findFirst.mockReset();
  mocks.tx.customer.create.mockReset();
  mocks.tx.customer.update.mockReset();
  mocks.rlsTransaction.mockReset();
  mocks.transaction.mockReset();
  mocks.nextBusinessNo.mockReset();
  mocks.requirePermission.mockReset();
  mocks.audit.mockClear();
  mocks.existing = { id: 'cust-1', ownerUserId: 'admin-1', deletedAt: null };
  mocks.creditCodeDup = null;

  mocks.rlsTransaction.mockImplementation(
    async (_prisma: unknown, _user: unknown, cb: (tx: unknown) => Promise<unknown>) =>
      cb(mocks.tx),
  );
  mocks.transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb(mocks.tx),
  );
  mocks.nextBusinessNo.mockResolvedValue('QT-C-202612-0001');
  mocks.requirePermission.mockReturnValue(undefined);
  // updateCustomer 先按 id 查 existing, assertCreditCodeAvailable 再按 unifiedSocialCreditCode 查重
  mocks.tx.customer.findFirst.mockImplementation(
    async (args: { where: Record<string, unknown> }) => {
      if (typeof args.where.unifiedSocialCreditCode === 'string') {
        return mocks.creditCodeDup;
      }
      return mocks.existing;
    },
  );
  mocks.tx.customer.create.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 'cust-new', ...data }),
  );
  mocks.tx.customer.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: where.id,
      ...mocks.existing,
      ...data,
    }),
  );
});

describe('createCustomer 统一社会信用代码查重', () => {
  it('① 传空串/空白/undefined 时归一为 null 且不查重', async () => {
    for (const value of ['', '   ', undefined]) {
      mocks.tx.customer.findFirst.mockClear();
      mocks.tx.customer.create.mockClear();
      await createCustomer(admin, { ...baseCreateInput, unifiedSocialCreditCode: value });
      expect(mocks.tx.customer.findFirst).not.toHaveBeenCalled();
      expect(mocks.tx.customer.create).toHaveBeenCalledTimes(1);
      const createArgs = mocks.tx.customer.create.mock.calls[0]![0] as {
        data: Record<string, unknown>;
      };
      expect(createArgs.data.unifiedSocialCreditCode).toBeNull();
    }
  });

  it('非空信用代码 trim 后查未删客户并写入规范化值', async () => {
    const normalized = '91330100MA27XXXX1A';
    await createCustomer(admin, {
      ...baseCreateInput,
      unifiedSocialCreditCode: `  ${normalized}  `,
    });
    expect(mocks.tx.customer.findFirst).toHaveBeenCalledTimes(1);
    expect(mocks.tx.customer.findFirst).toHaveBeenCalledWith({
      where: { unifiedSocialCreditCode: normalized, deletedAt: null },
      select: { name: true },
    });
    const createArgs = mocks.tx.customer.create.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect(createArgs.data.unifiedSocialCreditCode).toBe(normalized);
  });

  it('② 信用代码已被未删客户占用时抛 422 且不调用 tx.customer.create', async () => {
    mocks.creditCodeDup = { name: '已占用客户' };
    await expect(
      createCustomer(admin, {
        ...baseCreateInput,
        unifiedSocialCreditCode: '91330100MA27XXXX1A',
      }),
    ).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED,
      status: 422,
    });
    expect(mocks.tx.customer.create).not.toHaveBeenCalled();
  });
});

describe('updateCustomer 统一社会信用代码查重', () => {
  it('未传 unifiedSocialCreditCode 时不查重且不修改该字段', async () => {
    await updateCustomer(admin, 'cust-1', { name: '仅改名称' });
    expect(mocks.tx.customer.findFirst).toHaveBeenCalledTimes(1);
    expect(mocks.tx.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'cust-1', deletedAt: null },
    });
    const updateArgs = mocks.tx.customer.update.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect('unifiedSocialCreditCode' in updateArgs.data).toBe(false);
  });

  it('③ 显式传入时 excludeId 排除自身查重，trim 后覆盖 buildCustomerUpdateData 结果', async () => {
    const normalized = '91330100MA27XXXX1A';
    await updateCustomer(admin, 'cust-1', {
      unifiedSocialCreditCode: `  ${normalized}  `,
    });
    expect(mocks.tx.customer.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.tx.customer.findFirst).toHaveBeenLastCalledWith({
      where: {
        unifiedSocialCreditCode: normalized,
        deletedAt: null,
        id: { not: 'cust-1' },
      },
      select: { name: true },
    });
    const updateArgs = mocks.tx.customer.update.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect(updateArgs.data.unifiedSocialCreditCode).toBe(normalized);
  });

  it('③ 显式传入纯空白时归一为 null 且不查重', async () => {
    await updateCustomer(admin, 'cust-1', { unifiedSocialCreditCode: '   ' });
    expect(mocks.tx.customer.findFirst).toHaveBeenCalledTimes(1);
    const updateArgs = mocks.tx.customer.update.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect(updateArgs.data.unifiedSocialCreditCode).toBeNull();
  });

  it('信用代码被其他未删客户占用时抛 422 且不调用 tx.customer.update', async () => {
    mocks.creditCodeDup = { name: '其他占用客户' };
    await expect(
      updateCustomer(admin, 'cust-1', {
        unifiedSocialCreditCode: '91330100MA27XXXX1A',
      }),
    ).rejects.toMatchObject({
      errorCode: ERROR_CODES.VALIDATION_FAILED,
      status: 422,
    });
    expect(mocks.tx.customer.update).not.toHaveBeenCalled();
  });
});
