// P13: 回收站 — 查看/恢复已软删除的记录
// Plan 04 T3: getTrashList 覆盖 Customer / Contract / Attachment / Announcement 四类真实软删数据,
// 使用 SYSTEM_DATA 权限守门并提供精确分页、counts、删除人/原因;
// Plan 04 T4: 恢复预检 preflightTrashRestore + 每条独立 Serializable 事务串行恢复 restoreTrashItems,
// 兼容包装 restoreRecord 供旧 POST /api/admin/trash 使用 (Invoice/Payment 不支持回收站恢复).
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { ensureConfigFresh, getConfig } from '@/server/services/system/config';
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { audit } from "@/server/audit";
import { isValidCreditCode } from "@/lib/customer/credit-code";
import { MAX_PER_ENTITY } from "@/server/services/attachment/snapshot";
import type { SessionUser } from "@/lib/types/session";

export const TRASH_ENTITY_TYPES = ["Customer", "Contract", "Attachment", "Announcement"] as const;
export type TrashEntityType = (typeof TRASH_ENTITY_TYPES)[number];

export type TrashItem = {
  id: string;
  entityType: TrashEntityType;
  name: string;
  codeLabel: string;
  statusText: string;
  deletedAt: string;
  deletedBy: { name: string; employeeNo: string } | null;
  reason: string | null;
  parentDeleted: boolean;
  relationNote: string;
};

export type TrashListParams = {
  entityType?: string;
  keyword?: string;
  from?: Date;
  to?: Date;
  page?: number;
  pageSize?: number;
};

export type TrashListResult = {
  list: TrashItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<TrashEntityType, number>;
};

const ACTION_MAP: Record<TrashEntityType, string> = {
  Customer: "CUSTOMER_SOFT_DELETE",
  Contract: "CONTRACT_SOFT_DELETE",
  Attachment: "ATTACHMENT_SOFT_DELETE",
  Announcement: "ANNOUNCEMENT_DELETE",
};

const CONTRACT_STATUS_TEXT: Record<string, string> = {
  DRAFT: "草稿",
  ACTIVE: "生效中",
  CLOSED: "已完结",
};

const TRASH_ORDER_BY = [{ deletedAt: "desc" as const }, { id: "desc" as const }];

const CUSTOMER_SELECT = {
  id: true,
  code: true,
  name: true,
  unifiedSocialCreditCode: true,
  updatedById: true,
  deletedAt: true,
} as const;

const CONTRACT_SELECT = {
  id: true,
  title: true,
  contractNo: true,
  status: true,
  customerName: true,
  updatedById: true,
  deletedAt: true,
  customer: { select: { name: true, deletedAt: true } },
} as const;

const ATTACHMENT_SELECT = {
  id: true,
  originalName: true,
  size: true,
  isDeliverable: true,
  employeeProfileId: true,
  deletedAt: true,
  contract: { select: { contractNo: true, deletedAt: true } },
  invoice: { select: { invoiceNo: true, applicationNo: true } },
} as const;

const ANNOUNCEMENT_SELECT = {
  id: true,
  title: true,
  publishAt: true,
  pinned: true,
  deletedAt: true,
} as const;

type TrashRowDraft = Omit<TrashItem, "deletedBy" | "reason"> & {
  /** 仅 Customer / Contract 在无直接软删审计行时回退查询的 updatedById */
  fallbackUpdatedById: string | null;
};

export function mergeTrashPage<T extends { id: string; deletedAt: string }>(
  groups: T[][],
  skip: number,
  take: number
): T[] {
  return groups
    .flat()
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || b.id.localeCompare(a.id))
    .slice(skip, skip + take);
}

function formatAttachmentSize(size: number): string {
  return size < 1024 ? `${size} B` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

function extractReason(diff: unknown): string | null {
  if (typeof diff !== "object" || diff === null) return null;
  const after = (diff as { after?: unknown }).after;
  if (typeof after !== "object" || after === null) return null;
  const reason = (after as { reason?: unknown }).reason;
  if (typeof reason !== "string" || !reason.trim()) return null;
  if (reason === "***REDACTED***" || reason === "<redacted>") return null;
  return reason;
}

function mapCustomerDraft(r: Prisma.CustomerGetPayload<{ select: typeof CUSTOMER_SELECT }>): TrashRowDraft {
  return {
    id: r.id,
    entityType: "Customer",
    name: r.name,
    codeLabel: r.code,
    statusText: "—",
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : "",
    parentDeleted: false,
    relationNote: r.unifiedSocialCreditCode ? "统一社会信用代码已释放" : "",
    fallbackUpdatedById: r.updatedById,
  };
}

function mapContractDraft(r: Prisma.ContractGetPayload<{ select: typeof CONTRACT_SELECT }>): TrashRowDraft {
  const parentDeleted = Boolean(r.customer?.deletedAt);
  const customerName = r.customer?.name ?? r.customerName;
  return {
    id: r.id,
    entityType: "Contract",
    name: r.title || r.contractNo,
    codeLabel: r.contractNo,
    statusText: CONTRACT_STATUS_TEXT[r.status] || r.status || "—",
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : "",
    parentDeleted,
    relationNote: `所属客户：${customerName}${parentDeleted ? "（客户已删除）" : ""}`,
    fallbackUpdatedById: r.updatedById,
  };
}

function mapAttachmentDraft(r: Prisma.AttachmentGetPayload<{ select: typeof ATTACHMENT_SELECT }>): TrashRowDraft {
  return {
    id: r.id,
    entityType: "Attachment",
    name: r.originalName,
    codeLabel: formatAttachmentSize(r.size),
    statusText: r.isDeliverable ? "交付物附件" : "附件",
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : "",
    parentDeleted: Boolean(r.contract?.deletedAt),
    relationNote:
      r.contract?.contractNo ??
      (r.invoice ? r.invoice.invoiceNo ?? r.invoice.applicationNo : null) ??
      (r.employeeProfileId ? "员工档案附件" : "未关联单据"),
    fallbackUpdatedById: null,
  };
}

function mapAnnouncementDraft(
  r: Prisma.AnnouncementGetPayload<{ select: typeof ANNOUNCEMENT_SELECT }>
): TrashRowDraft {
  return {
    id: r.id,
    entityType: "Announcement",
    name: r.title,
    codeLabel: r.publishAt.toISOString(),
    statusText: r.pinned ? "置顶公告" : "普通公告",
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : "",
    parentDeleted: false,
    relationNote: "",
    fallbackUpdatedById: null,
  };
}

export async function getTrashList(user: SessionUser, params?: TrashListParams): Promise<TrashListResult> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.READ);

  const rawEntityType = params?.entityType;
  let singleEntityType: TrashEntityType | null = null;
  if (typeof rawEntityType === "string" && rawEntityType.length > 0) {
    if (!(TRASH_ENTITY_TYPES as readonly string[]).includes(rawEntityType)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "不支持的回收类型", 400);
    }
    singleEntityType = rawEntityType as TrashEntityType;
  }

  const page = Math.max(1, params?.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params?.pageSize ?? 20));
  const skip = (page - 1) * pageSize;

  const deletedAtFilter = {
    not: null,
    ...(params?.from ? { gte: params.from } : {}),
    ...(params?.to ? { lte: params.to } : {}),
  };
  const kw = params?.keyword?.trim() ?? "";

  const customerWhere: Prisma.CustomerWhereInput = {
    deletedAt: deletedAtFilter,
    ...(kw
      ? {
          OR: [
            { name: { contains: kw, mode: "insensitive" } },
            { code: { contains: kw, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const contractWhere: Prisma.ContractWhereInput = {
    deletedAt: deletedAtFilter,
    ...(kw
      ? {
          OR: [
            { title: { contains: kw, mode: "insensitive" } },
            { contractNo: { contains: kw, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const attachmentWhere: Prisma.AttachmentWhereInput = {
    deletedAt: deletedAtFilter,
    ...(kw ? { OR: [{ originalName: { contains: kw, mode: "insensitive" } }] } : {}),
  };
  const announcementWhere: Prisma.AnnouncementWhereInput = {
    deletedAt: deletedAtFilter,
    ...(kw ? { OR: [{ title: { contains: kw, mode: "insensitive" } }] } : {}),
  };

  // counts 始终统计 4 个类型 (仅受 keyword/时间过滤, 不受 entityType 过滤), 固定 Customer 第一顺序.
  const [customerCount, contractCount, attachmentCount, announcementCount] = await Promise.all([
    prisma.customer.count({ where: customerWhere }),
    prisma.contract.count({ where: contractWhere }),
    prisma.attachment.count({ where: attachmentWhere }),
    prisma.announcement.count({ where: announcementWhere }),
  ]);
  const counts: Record<TrashEntityType, number> = {
    Customer: customerCount,
    Contract: contractCount,
    Attachment: attachmentCount,
    Announcement: announcementCount,
  };

  let total: number;
  let drafts: TrashRowDraft[];
  if (singleEntityType) {
    total = counts[singleEntityType];
    switch (singleEntityType) {
      case "Customer": {
        const rows = await prisma.customer.findMany({
          where: customerWhere,
          orderBy: TRASH_ORDER_BY,
          skip,
          take: pageSize,
          select: CUSTOMER_SELECT,
        });
        drafts = rows.map(mapCustomerDraft);
        break;
      }
      case "Contract": {
        const rows = await prisma.contract.findMany({
          where: contractWhere,
          orderBy: TRASH_ORDER_BY,
          skip,
          take: pageSize,
          select: CONTRACT_SELECT,
        });
        drafts = rows.map(mapContractDraft);
        break;
      }
      case "Attachment": {
        const rows = await prisma.attachment.findMany({
          where: attachmentWhere,
          orderBy: TRASH_ORDER_BY,
          skip,
          take: pageSize,
          select: ATTACHMENT_SELECT,
        });
        drafts = rows.map(mapAttachmentDraft);
        break;
      }
      case "Announcement": {
        const rows = await prisma.announcement.findMany({
          where: announcementWhere,
          orderBy: TRASH_ORDER_BY,
          skip,
          take: pageSize,
          select: ANNOUNCEMENT_SELECT,
        });
        drafts = rows.map(mapAnnouncementDraft);
        break;
      }
    }
  } else {
    const [customers, contracts, attachments, announcements] = await Promise.all([
      prisma.customer.findMany({
        where: customerWhere,
        orderBy: TRASH_ORDER_BY,
        skip: 0,
        take: skip + pageSize,
        select: CUSTOMER_SELECT,
      }),
      prisma.contract.findMany({
        where: contractWhere,
        orderBy: TRASH_ORDER_BY,
        skip: 0,
        take: skip + pageSize,
        select: CONTRACT_SELECT,
      }),
      prisma.attachment.findMany({
        where: attachmentWhere,
        orderBy: TRASH_ORDER_BY,
        skip: 0,
        take: skip + pageSize,
        select: ATTACHMENT_SELECT,
      }),
      prisma.announcement.findMany({
        where: announcementWhere,
        orderBy: TRASH_ORDER_BY,
        skip: 0,
        take: skip + pageSize,
        select: ANNOUNCEMENT_SELECT,
      }),
    ]);
    total = customerCount + contractCount + attachmentCount + announcementCount;
    drafts = mergeTrashPage(
      [
        customers.map(mapCustomerDraft),
        contracts.map(mapContractDraft),
        attachments.map(mapAttachmentDraft),
        announcements.map(mapAnnouncementDraft),
      ],
      skip,
      pageSize
    );
  }

  if (drafts.length === 0) {
    return { list: [], total, page, pageSize, counts };
  }

  const orConds: Prisma.OperationLogWhereInput[] = [];
  for (const entity of TRASH_ENTITY_TYPES) {
    const ids = drafts.filter((d) => d.entityType === entity).map((d) => d.id);
    if (ids.length > 0) {
      orConds.push({ entity, entityId: { in: ids }, action: ACTION_MAP[entity] });
    }
  }

  const logMap = new Map<string, { actorId: string; diff: unknown }>();
  if (orConds.length > 0) {
    const logs = await prisma.operationLog.findMany({
      where: { OR: orConds },
      orderBy: { at: "desc" },
    });
    for (const log of logs) {
      const key = `${log.entity}:${log.entityId}`;
      if (!logMap.has(key)) {
        logMap.set(key, { actorId: log.actorId, diff: log.diff });
      }
    }
  }

  const userIds = new Set<string>();
  for (const d of drafts) {
    const log = logMap.get(`${d.entityType}:${d.id}`);
    if (log?.actorId) {
      userIds.add(log.actorId);
    } else if (!log && d.fallbackUpdatedById) {
      userIds.add(d.fallbackUpdatedById);
    }
  }

  const userMap = new Map<string, { name: string; employeeNo: string }>();
  if (userIds.size > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, name: true, employeeNo: true },
    });
    for (const u of users) {
      userMap.set(u.id, { name: u.name, employeeNo: u.employeeNo });
    }
  }

  const list: TrashItem[] = drafts.map((d) => {
    const { fallbackUpdatedById, ...rest } = d;
    const log = logMap.get(`${d.entityType}:${d.id}`);
    let deletedBy: { name: string; employeeNo: string } | null = null;
    if (log) {
      deletedBy = userMap.get(log.actorId) ?? null;
    } else if (fallbackUpdatedById) {
      deletedBy = userMap.get(fallbackUpdatedById) ?? null;
    }
    return {
      ...rest,
      deletedBy,
      reason: log ? extractReason(log.diff) : null,
    };
  });

  return { list, total, page, pageSize, counts };
}

export type TrashPreflightItem = {
  entityType: TrashEntityType | string;
  id: string;
  label: string;
  canRestore: boolean;
  error?: string;
  conflicts: Array<{
    field: "contractNo" | "unifiedSocialCreditCode";
    label: string;
    currentValue: string;
    suggestedValue: string;
  }>;
  parent?: { entityType: string; id: string; label: string; isDeleted: boolean };
  requiresParentRestore?: boolean;
};

export type RestoreItemInput = {
  entityType: string;
  id: string;
  overrides?: { contractNo?: string; unifiedSocialCreditCode?: string | null };
  restoreWithParent?: boolean;
};

type RestoreSuccessItem = { entityType: string; id: string; name: string };
type RestoreFailureItem = { entityType: string; id: string; name: string; reason: string };

export type RestoreTrashResult = {
  succeeded: RestoreSuccessItem[];
  failed: RestoreFailureItem[];
  succeededCount: number;
  failedCount: number;
};

type RestoredChildCounts = { attachments: number; invoices: number; payments: number };
type TxClient = Prisma.TransactionClient;

function isTrashEntityType(value: string): value is TrashEntityType {
  return (TRASH_ENTITY_TYPES as readonly string[]).includes(value);
}

function parseTrashEntityType(value: string): TrashEntityType {
  if (!isTrashEntityType(value)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "不支持的回收类型", 400);
  }
  return value;
}

/** 合同号查重：原号被未删记录占用时按 -R / -R2 ... 最多尝试 20 次，候选总长不超过 50。 */
async function suggestContractNo(
  db: Pick<typeof prisma, "contract">,
  baseNo: string,
  excludeId: string
): Promise<{ occupied: boolean; suggestedValue: string }> {
  const occupied = await db.contract.findFirst({
    where: { contractNo: baseNo, deletedAt: null, id: { not: excludeId } },
    select: { id: true },
  });
  if (!occupied) return { occupied: false, suggestedValue: baseNo };

  for (let i = 1; i <= 20; i++) {
    const suffix = i === 1 ? "-R" : `-R${i}`;
    const candidate = baseNo.slice(0, 46) + suffix;
    const dup = await db.contract.findFirst({
      where: { contractNo: candidate, deletedAt: null, id: { not: excludeId } },
      select: { id: true },
    });
    if (!dup) return { occupied: true, suggestedValue: candidate };
  }
  return { occupied: true, suggestedValue: "" };
}

export async function preflightTrashRestore(
  user: SessionUser,
  items: Array<{ entityType: string; id: string }>
): Promise<{ results: TrashPreflightItem[] }> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE);

  const results: TrashPreflightItem[] = [];
  for (const item of items.slice(0, 100)) {
    const { entityType, id } = item;
    if (!isTrashEntityType(entityType)) {
      results.push({
        entityType,
        id,
        label: id,
        canRestore: false,
        error: "不支持的回收类型",
        conflicts: [],
      });
      continue;
    }

    if (entityType === "Customer") {
      const row = await prisma.customer.findUnique({ where: { id } });
      if (!row) {
        results.push({ entityType, id, label: id, canRestore: false, error: "记录不存在", conflicts: [] });
        continue;
      }
      if (!row.deletedAt) {
        results.push({
          entityType,
          id,
          label: row.name,
          canRestore: false,
          error: "记录未处于回收站状态",
          conflicts: [],
        });
        continue;
      }
      const conflicts: TrashPreflightItem["conflicts"] = [];
      if (row.unifiedSocialCreditCode) {
        const occupied = await prisma.customer.findFirst({
          where: { unifiedSocialCreditCode: row.unifiedSocialCreditCode, deletedAt: null, id: { not: row.id } },
          select: { id: true },
        });
        if (occupied) {
          conflicts.push({
            field: "unifiedSocialCreditCode",
            label: "统一社会信用代码",
            currentValue: row.unifiedSocialCreditCode,
            suggestedValue: "",
          });
        }
      }
      results.push({ entityType, id, label: row.name, canRestore: true, conflicts });
      continue;
    }

    if (entityType === "Contract") {
      const row = await prisma.contract.findUnique({
        where: { id },
        include: { customer: { select: { name: true, deletedAt: true } } },
      });
      if (!row) {
        results.push({ entityType, id, label: id, canRestore: false, error: "记录不存在", conflicts: [] });
        continue;
      }
      const label = row.title ? `${row.title}（${row.contractNo}）` : row.contractNo;
      if (!row.deletedAt) {
        results.push({
          entityType,
          id,
          label,
          canRestore: false,
          error: "记录未处于回收站状态",
          conflicts: [],
        });
        continue;
      }
      const suggestion = await suggestContractNo(prisma, row.contractNo, row.id);
      const conflicts: TrashPreflightItem["conflicts"] = [];
      if (suggestion.occupied) {
        conflicts.push({
          field: "contractNo",
          label: "合同编号",
          currentValue: row.contractNo,
          suggestedValue: suggestion.suggestedValue,
        });
      }
      const itemResult: TrashPreflightItem = { entityType, id, label, canRestore: true, conflicts };
      if (row.customer?.deletedAt) {
        itemResult.parent = {
          entityType: "Customer",
          id: row.customerId,
          label: row.customer.name,
          isDeleted: true,
        };
        itemResult.requiresParentRestore = true;
      }
      results.push(itemResult);
      continue;
    }

    if (entityType === "Attachment") {
      const row = await prisma.attachment.findUnique({
        where: { id },
        include: { contract: { select: { deletedAt: true, contractNo: true } } },
      });
      if (!row) {
        results.push({ entityType, id, label: id, canRestore: false, error: "记录不存在", conflicts: [] });
        continue;
      }
      if (!row.deletedAt) {
        results.push({
          entityType,
          id,
          label: row.originalName,
          canRestore: false,
          error: "记录未处于回收站状态",
          conflicts: [],
        });
        continue;
      }
      const itemResult: TrashPreflightItem = {
        entityType,
        id,
        label: row.originalName,
        canRestore: true,
        conflicts: [],
      };
      // 所属合同仍在回收站只作提示, 允许单独恢复附件
      if (row.contract?.deletedAt && row.contractId) {
        itemResult.parent = {
          entityType: "Contract",
          id: row.contractId,
          label: row.contract.contractNo,
          isDeleted: true,
        };
      }
      results.push(itemResult);
      continue;
    }

    const row = await prisma.announcement.findUnique({ where: { id } });
    if (!row) {
      results.push({ entityType, id, label: id, canRestore: false, error: "记录不存在", conflicts: [] });
    } else if (!row.deletedAt) {
      results.push({
        entityType,
        id,
        label: row.title,
        canRestore: false,
        error: "记录未处于回收站状态",
        conflicts: [],
      });
    } else {
      results.push({ entityType, id, label: row.title, canRestore: true, conflicts: [] });
    }
  }

  return { results };
}

async function lockTrashRow(tx: TxClient, entityType: TrashEntityType, id: string): Promise<void> {
  switch (entityType) {
    case "Customer":
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${id} FOR UPDATE`;
      return;
    case "Contract":
      await tx.$queryRaw`SELECT id FROM "Contract" WHERE id = ${id} FOR UPDATE`;
      return;
    case "Attachment":
      await tx.$queryRaw`SELECT id FROM "Attachment" WHERE id = ${id} FOR UPDATE`;
      return;
    case "Announcement":
      await tx.$queryRaw`SELECT id FROM "Announcement" WHERE id = ${id} FOR UPDATE`;
      return;
  }
}

function assertRestorable(row: { deletedAt: Date | null } | null): asserts row is { deletedAt: Date } {
  if (!row || !row.deletedAt) {
    throw new ApiError(ERROR_CODES.NOT_FOUND, "记录不存在或已被恢复", 404);
  }
}

async function restoreCustomerInTx(
  tx: TxClient,
  id: string,
  item: RestoreItemInput,
  actorId: string
): Promise<{ name: string; originalDeletedAt: Date }> {
  const row = await tx.customer.findUnique({ where: { id } });
  assertRestorable(row);
  const originalDeletedAt = row.deletedAt;

  const ov = item.overrides;
  const hasCcKey =
    !!ov &&
    Object.prototype.hasOwnProperty.call(ov, "unifiedSocialCreditCode") &&
    ov.unifiedSocialCreditCode !== undefined;
  const data: { deletedAt: null; updatedById: string; unifiedSocialCreditCode?: string | null } = {
    deletedAt: null,
    updatedById: actorId,
  };

  if (hasCcKey) {
    const rawCc = ov.unifiedSocialCreditCode;
    const trimmed = typeof rawCc === "string" ? rawCc.trim() : "";
    const normalizedCc = trimmed.length > 0 ? trimmed : null;
    if (normalizedCc !== null) {
      if (!isValidCreditCode(normalizedCc)) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "统一社会信用代码格式错误", 400);
      }
      const dup = await tx.customer.findFirst({
        where: { unifiedSocialCreditCode: normalizedCc, deletedAt: null, id: { not: id } },
        select: { id: true },
      });
      if (dup) {
        throw new ApiError(ERROR_CODES.CONFLICT, "统一社会信用代码已被占用", 409);
      }
    }
    data.unifiedSocialCreditCode = normalizedCc;
  } else if (row.unifiedSocialCreditCode) {
    const dup = await tx.customer.findFirst({
      where: { unifiedSocialCreditCode: row.unifiedSocialCreditCode, deletedAt: null, id: { not: id } },
      select: { id: true },
    });
    if (dup) {
      throw new ApiError(ERROR_CODES.CONFLICT, "统一社会信用代码已被其他记录占用，请修改后再恢复", 409);
    }
  }

  await tx.customer.update({ where: { id }, data });
  return { name: row.name, originalDeletedAt };
}

async function restoreContractInTx(
  tx: TxClient,
  id: string,
  item: RestoreItemInput,
  actorId: string
): Promise<{ name: string; originalDeletedAt: Date; restoredChildCounts: RestoredChildCounts }> {
  const row = await tx.contract.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, name: true, deletedAt: true, unifiedSocialCreditCode: true } },
    },
  });
  assertRestorable(row);
  const originalDeletedAt = row.deletedAt;

  if (row.customer?.deletedAt) {
    if (!item.restoreWithParent) {
      throw new ApiError(ERROR_CODES.CONFLICT, "所属客户也在回收站，请勾选同时恢复所属客户", 409);
    }
    if (row.customer.unifiedSocialCreditCode) {
      const parentCcDup = await tx.customer.findFirst({
        where: {
          unifiedSocialCreditCode: row.customer.unifiedSocialCreditCode,
          deletedAt: null,
          id: { not: row.customerId },
        },
        select: { id: true },
      });
      if (parentCcDup) {
        throw new ApiError(
          ERROR_CODES.CONFLICT,
          "父客户的信用代码已被占用，请先单独恢复客户并处理冲突",
          409
        );
      }
    }
    await tx.customer.update({
      where: { id: row.customerId },
      data: { deletedAt: null, updatedById: actorId },
    });
  }

  const rawNo = item.overrides?.contractNo;
  const newNo = typeof rawNo === "string" && rawNo.trim() ? rawNo.trim() : null;
  if (newNo) {
    if (newNo.length < 1 || newNo.length > 50) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "新合同编号长度须为 1-50 个字符", 400);
    }
    const dup = await tx.contract.findFirst({
      where: { contractNo: newNo, deletedAt: null, id: { not: id } },
      select: { id: true },
    });
    if (dup) {
      throw new ApiError(ERROR_CODES.CONFLICT, "新合同编号已被使用", 409);
    }
  } else {
    const dup = await tx.contract.findFirst({
      where: { contractNo: row.contractNo, deletedAt: null, id: { not: id } },
      select: { id: true },
    });
    if (dup) {
      throw new ApiError(ERROR_CODES.CONFLICT, "合同编号已被其他记录占用，请修改编号后恢复", 409);
    }
  }

  // 不写 status, 保持原合同状态不变
  await tx.contract.update({
    where: { id },
    data: { deletedAt: null, updatedById: actorId, ...(newNo ? { contractNo: newNo } : {}) },
  });

  // 仅恢复与主合同同批删除 (deletedAt 精确相等) 的附件、DRAFT 发票、PLANNED 回款
  const r1 = await tx.attachment.updateMany({
    where: { contractId: id, deletedAt: originalDeletedAt },
    data: { deletedAt: null },
  });
  const r2 = await tx.invoice.updateMany({
    where: { contractId: id, status: "DRAFT", deletedAt: originalDeletedAt },
    data: { deletedAt: null, updatedById: actorId },
  });
  const r3 = await tx.payment.updateMany({
    where: { contractId: id, status: "PLANNED", deletedAt: originalDeletedAt },
    data: { deletedAt: null, updatedById: actorId },
  });

  return {
    name: newNo ?? row.contractNo,
    originalDeletedAt,
    restoredChildCounts: { attachments: r1.count, invoices: r2.count, payments: r3.count },
  };
}

async function restoreAttachmentInTx(
  tx: TxClient,
  id: string
): Promise<{ name: string; originalDeletedAt: Date }> {
  const row = await tx.attachment.findUnique({
    where: { id },
    select: {
      id: true,
      originalName: true,
      deletedAt: true,
      contractId: true,
      invoiceId: true,
      isDeliverable: true,
      mimeType: true,
      size: true,
      uploadedById: true,
      uploadedAt: true,
    },
  });
  assertRestorable(row);
  const originalDeletedAt = row.deletedAt;
  // Attachment 无 updatedById 列, 且允许单独恢复 (不自动改所属合同)
  await tx.attachment.update({ where: { id }, data: { deletedAt: null } });

  const snapshot = {
    id: row.id,
    name: row.originalName,
    mimeType: row.mimeType,
    size: row.size,
    uploadedBy: row.uploadedById,
    uploadedAt: row.uploadedAt.toISOString(),
  };

  if (row.contractId && !row.isDeliverable) {
    const parent = await tx.contract.findUnique({
      where: { id: row.contractId },
      select: { deletedAt: true, attachments: true },
    });
    if (parent && parent.deletedAt === null) {
      const list = Array.isArray(parent.attachments)
        ? parent.attachments.filter((x): x is Prisma.JsonObject => Boolean(x) && typeof x === "object" && !Array.isArray(x))
        : [];
      if (!list.some((a) => a.id === row.id)) {
        if (list.length >= MAX_PER_ENTITY) {
          throw new ApiError(ERROR_CODES.CONFLICT, "所属合同附件已满 5 个，请先调整后再恢复", 409);
        }
        await tx.contract.update({
          where: { id: row.contractId },
          data: { attachments: [...list, snapshot] as unknown as Prisma.InputJsonValue },
        });
      }
    }
  }

  if (row.invoiceId) {
    const parent = await tx.invoice.findUnique({
      where: { id: row.invoiceId },
      select: { deletedAt: true, attachments: true },
    });
    if (parent && parent.deletedAt === null) {
      const list = Array.isArray(parent.attachments)
        ? parent.attachments.filter((x): x is Prisma.JsonObject => Boolean(x) && typeof x === "object" && !Array.isArray(x))
        : [];
      if (!list.some((a) => a.id === row.id)) {
        if (list.length >= MAX_PER_ENTITY) {
          throw new ApiError(ERROR_CODES.CONFLICT, "所属发票附件已满 5 个，请先调整后再恢复", 409);
        }
        await tx.invoice.update({
          where: { id: row.invoiceId },
          data: { attachments: [...list, snapshot] as unknown as Prisma.InputJsonValue },
        });
      }
    }
  }

  return { name: row.originalName, originalDeletedAt };
}

async function restoreAnnouncementInTx(
  tx: TxClient,
  id: string
): Promise<{ name: string; originalDeletedAt: Date }> {
  const row = await tx.announcement.findUnique({
    where: { id },
    select: { id: true, title: true, deletedAt: true },
  });
  assertRestorable(row);
  const originalDeletedAt = row.deletedAt;
  // Announcement 无 updatedById 列
  await tx.announcement.update({ where: { id }, data: { deletedAt: null } });
  return { name: row.title, originalDeletedAt };
}

async function restoreOneInTx(actorId: string, item: RestoreItemInput): Promise<RestoreSuccessItem> {
  try {
    const entityType = parseTrashEntityType(item.entityType);
    return await prisma.$transaction(
      async (tx) => {
        const id = item.id;
        await lockTrashRow(tx, entityType, id);

        let name: string;
        let originalDeletedAt: Date;
        let restoredChildCounts: RestoredChildCounts = { attachments: 0, invoices: 0, payments: 0 };

        if (entityType === "Customer") {
          const r = await restoreCustomerInTx(tx, id, item, actorId);
          name = r.name;
          originalDeletedAt = r.originalDeletedAt;
        } else if (entityType === "Contract") {
          const r = await restoreContractInTx(tx, id, item, actorId);
          name = r.name;
          originalDeletedAt = r.originalDeletedAt;
          restoredChildCounts = r.restoredChildCounts;
        } else if (entityType === "Attachment") {
          const r = await restoreAttachmentInTx(tx, id);
          name = r.name;
          originalDeletedAt = r.originalDeletedAt;
        } else {
          const r = await restoreAnnouncementInTx(tx, id);
          name = r.name;
          originalDeletedAt = r.originalDeletedAt;
        }

        await audit(tx, {
          actorId,
          action: "TRASH_RESTORE",
          entity: entityType,
          entityId: id,
          before: { deleted: true, deletedAt: originalDeletedAt.toISOString() },
          after: {
            deleted: false,
            restoredChildCounts,
            ...(item.overrides ? { overrides: item.overrides } : {}),
            statusPreserved: true,
          },
        });

        return { entityType, id, name };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 5000,
        timeout: 20000,
      }
    );
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const message =
        item.entityType === "Customer"
          ? "统一社会信用代码已被占用，请修改后再恢复"
          : "合同编号已被占用，请修改编号后再恢复";
      throw new ApiError(ERROR_CODES.CONFLICT, message, 409);
    }
    throw e;
  }
}

export async function restoreTrashItems(
  user: SessionUser,
  items: RestoreItemInput[]
): Promise<RestoreTrashResult> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE);

  const succeeded: RestoreSuccessItem[] = [];
  const failed: RestoreFailureItem[] = [];
  // 串行处理: 每条记录独立事务, 单条失败不回滚已成功项
  for (const item of items) {
    try {
      succeeded.push(await restoreOneInTx(user.id, item));
    } catch (e) {
      failed.push({
        entityType: item.entityType,
        id: item.id,
        name: `${item.entityType}#${item.id}`,
        reason: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return {
    succeeded,
    failed,
    succeededCount: succeeded.length,
    failedCount: failed.length,
  };
}

export async function restoreRecord(
  user: SessionUser,
  entityType: string,
  id: string
): Promise<{ restored: true; name: string }> {
  const res = await restoreTrashItems(user, [{ entityType, id }]);
  if (res.failed.length > 0) {
    throw new ApiError(ERROR_CODES.CONFLICT, res.failed[0]!.reason, 422);
  }
  return { restored: true as const, name: res.succeeded[0]!.name };
}

export async function getTrashRetentionRules(
  user: SessionUser
): Promise<{
  archiveAfterReadDays: number;
  purgeDeletedAfterDays: number;
  purgeNext7DaysCount: number;
  overduePurgeCount: number;
  archivePendingEstimate: number;
}> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.READ);
  await ensureConfigFresh();

  const a = getConfig<number>('message.archiveAfterReadDays');
  const p = getConfig<number>('message.purgeDeletedAfterDays');
  const now = Date.now();
  const DAY = 86_400_000;

  const [purgeNext7DaysCount, overduePurgeCount, archivePendingEstimate] = await Promise.all([
    prisma.message.count({
      where: {
        deletedAt:
          p > 7
            ? {
                not: null,
                gt: new Date(now - p * DAY),
                lte: new Date(now - (p - 7) * DAY),
              }
            : { not: null, gt: new Date(now - p * DAY) },
      },
    }),
    prisma.message.count({
      where: { deletedAt: { not: null, lte: new Date(now - p * DAY) } },
    }),
    prisma.message.count({
      where: {
        readAt: { not: null, lte: new Date(now - a * DAY) },
        deletedAt: null,
      },
    }),
  ]);

  return {
    archiveAfterReadDays: a,
    purgeDeletedAfterDays: p,
    purgeNext7DaysCount,
    overduePurgeCount,
    archivePendingEstimate,
  };
}
