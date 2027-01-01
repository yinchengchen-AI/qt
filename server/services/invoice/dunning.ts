// 发票催收跟进（DunningNote）：append-only 只追加，不提供修改/删除接口。
// 权限与归属沿用 createPayment 口径：PAYMENT.CREATE + assertRecordWritable（SALES/EXPERT 仅本人负责合同）。
import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { assertRecordWritable } from "@/server/auth/ownership";
import { audit } from "@/server/audit";
import { parseFlexibleBoundary } from "@/server/services/statistics/period";
import type { DunningCreateInput } from "@/lib/validators/dunning";

export type DunningNoteView = {
  id: string;
  invoiceId: string;
  status: string;
  channel: string;
  promisedDate: string | null;
  lastContactAt: string;
  remark: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
};

type RawNoteWithActor = {
  id: string;
  invoiceId: string;
  status: string;
  channel: string;
  promisedDate: Date | null;
  lastContactAt: Date;
  remark: string | null;
  actorId: string;
  actor: { name: string };
  createdAt: Date;
};

function toView(n: RawNoteWithActor): DunningNoteView {
  return {
    id: n.id,
    invoiceId: n.invoiceId,
    status: n.status,
    channel: n.channel,
    promisedDate: n.promisedDate ? n.promisedDate.toISOString() : null,
    lastContactAt: n.lastContactAt.toISOString(),
    remark: n.remark,
    actorId: n.actorId,
    actorName: n.actor.name,
    createdAt: n.createdAt.toISOString(),
  };
}

const NOTE_INCLUDE = { actor: { select: { name: true } } } as const;

function parseLastContactAt(raw?: string): Date {
  if (!raw) return new Date();
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `联系时间格式无效 "${raw}"`, 400);
  }
  return d;
}

function parsePromisedDate(raw?: string | null): Date | null {
  if (raw == null || raw.trim() === "") return null;
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    return parseFlexibleBoundary(v, false);
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `承诺付款日期格式无效 "${raw}"`, 400);
  }
  return d;
}

export async function listDunningNotes(user: SessionUser, invoiceId: string): Promise<DunningNoteView[]> {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
  const inv = await prisma.invoice.findFirst({ where: { id: invoiceId, deletedAt: null }, select: { id: true } });
  if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);

  const rows = await prisma.dunningNote.findMany({
    where: { invoiceId },
    include: NOTE_INCLUDE,
    orderBy: [{ lastContactAt: "desc" }, { createdAt: "desc" }],
    take: 100,
  });
  return rows.map(toView);
}

export async function createDunningNote(
  user: SessionUser,
  invoiceId: string,
  input: DunningCreateInput,
): Promise<DunningNoteView> {
  requirePermission(user.roleCode, RESOURCE.PAYMENT, ACTION.CREATE);
  const lastContactAt = parseLastContactAt(input.lastContactAt);
  const promisedDate = parsePromisedDate(input.promisedDate);
  const remark = input.remark?.trim() || null;

  return prisma.$transaction(async (tx) => {
    const inv = await tx.invoice.findFirst({
      where: { id: invoiceId, deletedAt: null },
      select: { id: true, contract: { select: { ownerUserId: true } } },
    });
    if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
    assertRecordWritable(user, inv.contract.ownerUserId, "催收记录");

    const created = await tx.dunningNote.create({
      data: {
        invoiceId,
        status: input.status,
        channel: input.channel,
        lastContactAt,
        promisedDate,
        remark,
        actorId: user.id,
      },
      include: NOTE_INCLUDE,
    });

    await audit(tx, {
      actorId: user.id,
      action: "DUNNING_NOTE_CREATE",
      entity: "DunningNote",
      entityId: created.id,
      after: {
        invoiceId,
        status: created.status,
        channel: created.channel,
        lastContactAt: created.lastContactAt.toISOString(),
        promisedDate: created.promisedDate ? created.promisedDate.toISOString() : null,
        remark: created.remark,
      },
    });
    return toView(created);
  });
}
