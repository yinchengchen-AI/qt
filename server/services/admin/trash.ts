// P13: 回收站 — 查看/恢复已软删除的记录
// Plan 04 T3: getTrashList 覆盖 Customer / Contract / Attachment / Announcement 四类真实软删数据,
// 使用 SYSTEM_DATA 权限守门并提供精确分页、counts、删除人/原因;
// 旧 restoreRecord 临时保留 (改 SYSTEM_DATA.UPDATE 权限), 由 Task 4 替换.
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { audit } from "@/server/audit";
import type { SessionUser } from "@/lib/types/session";
import { ownerEq, ownerViaContract } from "@/server/auth/ownership";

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
  invoice: { select: { invoiceNo: true } },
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
      r.invoice?.invoiceNo ??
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

type LegacyEntityConfig = {
  model: keyof typeof prisma;
  nameField: string;
  /** 行级隔离: SALES 角色只看到自己的记录 */
  ownerFilter: (user: SessionUser) => Record<string, unknown>;
};

// Task 4 替换 restoreRecord 后删除
const LEGACY_RESTORE_CONFIG: Record<string, LegacyEntityConfig> = {
  Customer: { model: "customer", nameField: "name", ownerFilter: (u) => ownerEq(u) },
  Contract: { model: "contract", nameField: "contractNo", ownerFilter: (u) => ownerEq(u) },
  Invoice: { model: "invoice", nameField: "invoiceNo", ownerFilter: (u) => ownerViaContract(u) },
  Payment: { model: "payment", nameField: "paymentNo", ownerFilter: (u) => ownerViaContract(u) },
};

export async function restoreRecord(
  user: SessionUser,
  entityType: string,
  id: string
): Promise<{ restored: boolean; name: string }> {
  requirePermission(user.roleCode, RESOURCE.SYSTEM_DATA, ACTION.UPDATE);
  const cfg = LEGACY_RESTORE_CONFIG[entityType];
  if (!cfg) throw new ApiError(ERROR_CODES.NOT_FOUND, `不支持的实体类型: ${entityType}`, 400);

  type AnyRestoreModel = {
    findFirst(args: Record<string, unknown>): Promise<{ id: string; deletedAt: Date | null; [key: string]: unknown } | null>;
    update(args: Record<string, unknown>): Promise<unknown>;
  };
  const model = prisma[cfg.model] as unknown as AnyRestoreModel;
  const row = await model.findFirst({
    where: { id, deletedAt: { not: null }, ...cfg.ownerFilter(user) },
    select: { id: true, [cfg.nameField]: true, deletedAt: true }
  });

  if (!row) throw new ApiError(ERROR_CODES.NOT_FOUND, `记录不存在或未被删除: ${entityType}#${id}`, 404);

  await model.update({
    where: { id },
    data: { deletedAt: null }
  });

  const name = String(row[cfg.nameField] ?? id);

  await audit(prisma, {
    actorId: user.id,
    action: "TRASH_RESTORE",
    entity: entityType,
    entityId: id,
    before: { deleted: true },
    after: { deleted: false, name }
  });

  return { restored: true, name };
}
