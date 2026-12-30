import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const s3Send = vi.fn(async () => ({}));
  const txAttachmentUpdate = vi.fn(
    async (_args: { where: { id: string }; data: Record<string, unknown> }): Promise<Record<string, unknown>> => ({})
  );
  const txOcrDeleteMany = vi.fn(async () => ({ count: 1 }));
  const tx = {
    attachment: { update: txAttachmentUpdate },
    contractOcrResult: { deleteMany: txOcrDeleteMany },
  };
  return {
    tx,
    txAttachmentUpdate,
    txOcrDeleteMany,
    transaction: vi.fn(async (fn: (txArg: unknown) => Promise<unknown>) => fn(tx)),
    attachmentFindUnique: vi.fn(),
    userFindUnique: vi.fn(),
    contractFindUnique: vi.fn(),
    contractUpdate: vi.fn(async (_args: { where: { id: string }; data: Record<string, unknown> }) => ({})),
    invoiceFindUnique: vi.fn(),
    invoiceUpdate: vi.fn(async (_args: { where: { id: string }; data: Record<string, unknown> }) => ({})),
    audit: vi.fn(async () => ({})),
    s3Send,
    getS3Client: vi.fn(() => ({ send: s3Send })),
  };
});

const { s3Send } = mocks;

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    $transaction: mocks.transaction,
    attachment: { findUnique: mocks.attachmentFindUnique },
    user: { findUnique: mocks.userFindUnique },
    contract: { findUnique: mocks.contractFindUnique, update: mocks.contractUpdate },
    invoice: { findUnique: mocks.invoiceFindUnique, update: mocks.invoiceUpdate },
  },
}));

vi.mock('@/server/audit', () => ({
  audit: mocks.audit,
}));

vi.mock('@/server/storage/minio', () => ({
  ALLOWED_MIME_TYPES: new Set(['text/plain']),
  MAX_FILE_SIZE: 20 * 1024 * 1024,
  ensureBucketAndCors: vi.fn(async () => undefined),
  extFromMime: vi.fn(() => 'txt'),
  getBucket: vi.fn(() => 'test-bucket'),
  getS3Client: mocks.getS3Client,
  isAllowedMimeType: vi.fn(() => true),
  slugFilename: vi.fn((s: string) => s),
}));

import { softDeleteAttachment } from '@/server/storage/presign';

describe('softDeleteAttachment 附件软删审计', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (fn: (txArg: unknown) => Promise<unknown>) => fn(mocks.tx));
    mocks.txAttachmentUpdate.mockImplementation(async ({ data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: 'att-1',
      originalName: '合同扫描件.pdf',
      ...data,
    }));
    mocks.txOcrDeleteMany.mockResolvedValue({ count: 1 });
    mocks.audit.mockResolvedValue({ id: 'log-1' });
    mocks.userFindUnique.mockResolvedValue({ role: { code: 'ADMIN' } });
    mocks.contractFindUnique.mockResolvedValue({
      id: 'ct-1',
      ownerUserId: 'owner-1',
      signerId: 'signer-1',
      deletedAt: null,
      attachments: [{ id: 'att-1', name: '合同扫描件.pdf' }, { id: 'att-keep', name: '保留.pdf' }],
    });
    mocks.contractUpdate.mockResolvedValue({});
    mocks.invoiceFindUnique.mockResolvedValue({
      id: 'inv-1',
      deletedAt: null,
      attachments: [{ id: 'att-1', name: '发票凭证.pdf' }, { id: 'att-keep', name: '保留.pdf' }],
    });
    mocks.invoiceUpdate.mockResolvedValue({});
    s3Send.mockClear();
  });

  it('非交付物附件：在 $transaction 内用 tx 写 ATTACHMENT_SOFT_DELETE 审计，update 只写 deletedAt，不调 MinIO 删除', async () => {
    mocks.attachmentFindUnique.mockResolvedValueOnce({
      id: 'att-1',
      originalName: '合同扫描件.pdf',
      isDeliverable: false,
      deletedAt: null,
      contractId: 'ct-1',
      employeeProfileId: null,
      uploadedById: 'uploader-1',
      invoice: null,
    });

    await softDeleteAttachment('att-1', 'admin-deleter-1');

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txAttachmentUpdate).toHaveBeenCalledTimes(1);
    const updateArgs = mocks.txAttachmentUpdate.mock.calls[0]?.[0];
    if (!updateArgs) throw new Error('expected attachment.update to be called');
    expect(updateArgs.where).toEqual({ id: 'att-1' });
    expect(Object.keys(updateArgs.data)).toEqual(['deletedAt']);
    expect(updateArgs.data.deletedAt).toBeInstanceOf(Date);
    expect('updatedById' in updateArgs.data).toBe(false);

    expect(mocks.txOcrDeleteMany).toHaveBeenCalledWith({ where: { attachmentId: 'att-1' } });

    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const [auditTx, auditInput] = mocks.audit.mock.calls[0] as unknown as [
      unknown,
      {
        actorId: string;
        action: string;
        entity: string;
        entityId: string;
        before?: { originalName?: string };
        after?: { deleted?: boolean; deletedAt?: string };
      },
    ];
    expect(auditTx).toBe(mocks.tx);
    expect(auditInput).toMatchObject({
      actorId: 'admin-deleter-1',
      action: 'ATTACHMENT_SOFT_DELETE',
      entity: 'Attachment',
      entityId: 'att-1',
      before: { originalName: '合同扫描件.pdf' },
      after: { deleted: true },
    });
    expect(auditInput.after?.deletedAt).toBe((updateArgs.data.deletedAt as Date).toISOString());

    // 审计必须在事务提交前、且先写 deletedAt / 清 OCR 后落审计
    expect(mocks.txAttachmentUpdate.mock.invocationCallOrder[0]!).toBeLessThan(mocks.audit.mock.invocationCallOrder[0]!);
    expect(mocks.txOcrDeleteMany.mock.invocationCallOrder[0]!).toBeLessThan(mocks.audit.mock.invocationCallOrder[0]!);

    // 非交付物快照同步保留
    expect(mocks.contractUpdate).toHaveBeenCalledTimes(1);
    const snapArgs = mocks.contractUpdate.mock.calls[0]?.[0];
    const snapList = (snapArgs?.data.attachments ?? []) as Array<{ id: string }>;
    expect(snapList.map((a) => a.id)).toEqual(['att-keep']);

    // 软删不触碰 MinIO 对象（无 DeleteObject / Head / ensureBucket）
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(s3Send).not.toHaveBeenCalled();
  });

  it('交付物附件：签订人/负责人/管理员分支同样传 actorUserId 写审计，且不触发快照清理与 MinIO 调用', async () => {
    mocks.attachmentFindUnique.mockResolvedValueOnce({
      id: 'att-1',
      originalName: '交付报告.pdf',
      isDeliverable: true,
      deletedAt: null,
      contractId: 'ct-1',
      employeeProfileId: null,
      uploadedById: 'uploader-9',
      invoice: null,
    });
    mocks.txAttachmentUpdate.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'att-1',
      originalName: '交付报告.pdf',
      ...data,
    }));
    mocks.userFindUnique.mockResolvedValueOnce({ role: { code: 'SALES' } });

    await softDeleteAttachment('att-1', 'owner-1');

    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const [auditTx, auditInput] = mocks.audit.mock.calls[0] as unknown as [
      unknown,
      { actorId: string; action: string; before?: { originalName?: string } },
    ];
    expect(auditTx).toBe(mocks.tx);
    expect(auditInput.actorId).toBe('owner-1');
    expect(auditInput.action).toBe('ATTACHMENT_SOFT_DELETE');
    expect(auditInput.before).toEqual({ originalName: '交付报告.pdf' });

    expect(mocks.contractUpdate).not.toHaveBeenCalled();
    expect(mocks.getS3Client).not.toHaveBeenCalled();
    expect(s3Send).not.toHaveBeenCalled();
  });

  it('审计写入失败时中止后续快照更新并向调用方抛错', async () => {
    mocks.attachmentFindUnique.mockResolvedValueOnce({
      id: 'att-1',
      originalName: '合同扫描件.pdf',
      isDeliverable: false,
      deletedAt: null,
      contractId: 'ct-1',
      employeeProfileId: null,
      uploadedById: 'uploader-1',
      invoice: null,
    });
    mocks.audit.mockRejectedValueOnce(new Error('audit write failed'));

    await expect(softDeleteAttachment('att-1', 'admin-deleter-1')).rejects.toThrow('audit write failed');
    expect(mocks.contractUpdate).not.toHaveBeenCalled();
  });

  it('发票非交付物附件软删时同步清理 Invoice.attachments 快照，避免后续保存引用已删 ID', async () => {
    mocks.attachmentFindUnique.mockResolvedValueOnce({
      id: 'att-1',
      originalName: '发票凭证.pdf',
      isDeliverable: false,
      deletedAt: null,
      contractId: null,
      invoiceId: 'inv-1',
      employeeProfileId: null,
      uploadedById: 'uploader-1',
      invoice: { id: 'inv-1', applicantUserId: 'uploader-1', createdById: 'uploader-1', contractId: 'ct-1', contract: null },
    });

    await softDeleteAttachment('att-1', 'uploader-1');

    expect(mocks.invoiceUpdate).toHaveBeenCalledTimes(1);
    const args = mocks.invoiceUpdate.mock.calls[0]?.[0];
    const ids = ((args?.data.attachments ?? []) as Array<{ id: string }>).map((a) => a.id);
    expect(ids).toEqual(['att-keep']);
    expect(mocks.contractUpdate).not.toHaveBeenCalled();
  });
});
