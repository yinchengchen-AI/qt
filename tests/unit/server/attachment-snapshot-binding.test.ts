import { describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { resolveAttachmentSnapshots } from "@/server/services/attachment/snapshot";

describe("resolveAttachmentSnapshots 并发绑定保护", () => {
  it("预检后附件被删除或绑定时，updateMany 未覆盖全部行则返回 409", async () => {
    const tx = {
      attachment: {
        findMany: async () => [{
          id: "att-race",
          originalName: "race.pdf",
          mimeType: "application/pdf",
          size: 100,
          uploadedById: "uploader",
          uploadedAt: new Date("2027-01-01T00:00:00Z"),
          contractId: null,
          invoiceId: null,
          employeeProfileId: null,
          uploadCompletedAt: new Date("2027-01-01T00:00:00Z"),
        }],
        updateMany: async (args: { where: { deletedAt?: Date | null } }) => {
          if (args.where.deletedAt !== null) throw new Error("updateMany 缺少 deletedAt: null 竞态条件");
          return { count: 0 };
        },
      },
    } as unknown as Prisma.TransactionClient;

    await expect(resolveAttachmentSnapshots([{
      id: "att-race",
      name: "client-spoof.pdf",
      mimeType: "application/pdf",
      size: 1,
      uploadedBy: "uploader",
      uploadedAt: "2027-01-01T00:00:00.000Z",
    }], "Contract", "contract-target", tx, "uploader")).rejects.toMatchObject({
      status: 409,
      errorCode: "CONFLICT",
    });
  });
});
