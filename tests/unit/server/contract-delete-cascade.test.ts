import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  invoiceGroupBy: vi.fn(async () => [] as Array<{ status: string; _count: { _all: number } }>),
  paymentGroupBy: vi.fn(async () => [] as Array<{ status: string; _count: { _all: number } }>),
  attachmentCount: vi.fn(async () => 0),
  attachmentUpdateMany: vi.fn(async (_args: { data: Record<string, unknown> }) => ({ count: 1 })),
  attachmentFindMany: vi.fn(async () => [{ id: "att-1" }] as Array<{ id: string }>),
  invoiceUpdateMany: vi.fn(async () => ({ count: 1 })),
  paymentUpdateMany: vi.fn(async () => ({ count: 1 })),
  ocrDeleteMany: vi.fn(async () => ({ count: 0 })),
  contractFindFirst: vi.fn(),
  contractUpdate: vi.fn(),
  audit: vi.fn(async () => ({})),
}));

vi.mock("@/server/audit", () => ({ audit: mocks.audit }));

function makeTx() {
  return {
    contract: { findFirst: mocks.contractFindFirst, update: mocks.contractUpdate },
    invoice: { groupBy: mocks.invoiceGroupBy, updateMany: mocks.invoiceUpdateMany },
    payment: { groupBy: mocks.paymentGroupBy, updateMany: mocks.paymentUpdateMany },
    attachment: {
      count: mocks.attachmentCount,
      findMany: mocks.attachmentFindMany,
      updateMany: mocks.attachmentUpdateMany,
    },
    contractOcrResult: { deleteMany: mocks.ocrDeleteMany },
  };
}

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    ...makeTx(),
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(makeTx())),
  },
}));

import { softDeleteContract, getContractDeletePrecheck } from "@/server/services/contract/crud";
import type { SessionUser } from "@/lib/types/session";

const ADMIN = { id: "admin-1", roleCode: "ADMIN" } as unknown as SessionUser;

describe("合同删除级联与硬阻碍规则", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.contractFindFirst.mockResolvedValue({
      id: "c-1",
      status: "DRAFT",
      contractNo: "HT-1",
      deletedAt: null,
    });
    mocks.contractUpdate.mockImplementation(async (args: { data: { deletedAt: Date } }) => ({
      id: "c-1",
      deletedAt: args.data.deletedAt,
    }));
    mocks.invoiceGroupBy.mockResolvedValue([]);
    mocks.paymentGroupBy.mockResolvedValue([]);
    mocks.attachmentCount.mockResolvedValue(1);
  });

  it("预检区分可级联附件与硬阻碍已开票/确认回款", async () => {
    mocks.invoiceGroupBy.mockResolvedValueOnce([
      { status: "DRAFT", _count: { _all: 1 } },
      { status: "ISSUED", _count: { _all: 2 } },
      { status: "VOIDED", _count: { _all: 1 } },
    ]);
    mocks.paymentGroupBy.mockResolvedValueOnce([{ status: "CONFIRMED", _count: { _all: 1 } }]);
    const r = await getContractDeletePrecheck(ADMIN, "c-1");
    expect(r.attachments).toBe(1);
    expect(r.draftInvoices).toBe(1);
    expect(r.canCascadeDelete).toBe(false);
    expect(r.blocking.length).toBe(3);
  });

  it("仅附件未勾选级联抛 409，勾选后只写附件 deletedAt 并清理 OCR 缓存", async () => {
    await expect(softDeleteContract(ADMIN, "c-1")).rejects.toMatchObject({
      status: 409,
      details: expect.objectContaining({ reason: "CASCADE_REQUIRED" }),
    });
    await softDeleteContract(ADMIN, "c-1", { includeAttachments: true, reason: "作废草稿" });
    const attArgs = mocks.attachmentUpdateMany.mock.calls[0]?.[0];
    expect(attArgs?.data.deletedAt).toBeInstanceOf(Date);
    expect(attArgs && "updatedById" in attArgs.data).toBe(false);
    expect(mocks.ocrDeleteMany).toHaveBeenCalledWith({ where: { attachmentId: { in: ["att-1"] } } });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "CONTRACT_SOFT_DELETE",
        after: expect.objectContaining({
          deleted: true,
          reason: "作废草稿",
          cascadedAttachments: 1,
        }),
      })
    );
  });

  it("存在 ISSUED 发票时即使勾选 include 也拒绝且不碰附件", async () => {
    mocks.invoiceGroupBy.mockResolvedValue([{ status: "ISSUED", _count: { _all: 1 } }]);
    await expect(
      softDeleteContract(ADMIN, "c-1", { includeAttachments: true, includeDrafts: true })
    ).rejects.toMatchObject({ status: 403, errorCode: "ENTITY_IMMUTABLE" });
    expect(mocks.attachmentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.invoiceUpdateMany).not.toHaveBeenCalled();
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.contractUpdate).not.toHaveBeenCalled();
  });

  it("预检区分直接可删与勾选草稿后可级联删", async () => {
    mocks.attachmentCount.mockResolvedValueOnce(0);
    const direct = await getContractDeletePrecheck(ADMIN, "c-1");
    expect(direct).toEqual({
      attachments: 0,
      draftInvoices: 0,
      plannedPayments: 0,
      blocking: [],
      canDeleteDirectly: true,
      canCascadeDelete: false,
    });

    mocks.attachmentCount.mockResolvedValueOnce(0);
    mocks.invoiceGroupBy.mockResolvedValueOnce([{ status: "DRAFT", _count: { _all: 2 } }]);
    mocks.paymentGroupBy.mockResolvedValueOnce([{ status: "PLANNED", _count: { _all: 3 } }]);
    const cascadable = await getContractDeletePrecheck(ADMIN, "c-1");
    expect(cascadable).toEqual({
      attachments: 0,
      draftInvoices: 2,
      plannedPayments: 3,
      blocking: [],
      canDeleteDirectly: false,
      canCascadeDelete: true,
    });
  });

  it("勾选 includeDrafts 时级联草稿发票与 PLANNED 回款并透传同一 deletedAt 与 updatedById", async () => {
    mocks.attachmentCount.mockResolvedValueOnce(0);
    mocks.invoiceGroupBy.mockResolvedValueOnce([{ status: "DRAFT", _count: { _all: 2 } }]);
    mocks.paymentGroupBy.mockResolvedValueOnce([{ status: "PLANNED", _count: { _all: 3 } }]);
    mocks.invoiceUpdateMany.mockResolvedValueOnce({ count: 2 });
    mocks.paymentUpdateMany.mockResolvedValueOnce({ count: 3 });

    const res = await softDeleteContract(ADMIN, "c-1", { includeDrafts: true });

    const contractUpdateArgs = mocks.contractUpdate.mock.calls[0]?.[0] as
      | { data: { deletedAt: Date } }
      | undefined;
    const contractDeletedAt = contractUpdateArgs!.data.deletedAt;
    expect(res.deletedAt).toEqual(contractDeletedAt);
    expect(mocks.invoiceUpdateMany).toHaveBeenCalledWith({
      where: { contractId: "c-1", status: "DRAFT", deletedAt: null },
      data: { deletedAt: contractDeletedAt, updatedById: ADMIN.id },
    });
    expect(mocks.paymentUpdateMany).toHaveBeenCalledWith({
      where: { contractId: "c-1", status: "PLANNED", deletedAt: null },
      data: { deletedAt: contractDeletedAt, updatedById: ADMIN.id },
    });
    expect(mocks.attachmentUpdateMany).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        after: expect.objectContaining({
          reason: null,
          cascadedAttachments: 0,
          cascadedDraftInvoices: 2,
          cascadedPlannedPayments: 3,
        }),
      })
    );
  });
});
