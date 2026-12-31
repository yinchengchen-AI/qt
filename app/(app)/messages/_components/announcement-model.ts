import dayjs, { type Dayjs } from "dayjs";
import {
  ACTION,
  RESOURCE,
  hasPermissionInList,
  type Action,
  type Permission
} from "@/lib/shared/permissions";
import type { AnnouncementItem, AnnouncementSaveInput } from "@/lib/types/announcement";

export type AnnouncementActor = {
  userId?: string;
  roleCode?: string;
  permissions?: Permission[];
};

export type AnnouncementCapabilities = {
  canCreate: boolean;
  canViewReads: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

export function getAnnouncementCapabilities(
  actor: AnnouncementActor,
  item?: Pick<AnnouncementItem, "publishUserId">
): AnnouncementCapabilities {
  const has = (action: Action) =>
    hasPermissionInList(actor.permissions, RESOURCE.ANNOUNCEMENT, action);
  const isOwnerOrAdmin = Boolean(
    item && actor.userId && (actor.roleCode === "ADMIN" || item.publishUserId === actor.userId)
  );
  return {
    canCreate: has(ACTION.CREATE),
    canViewReads: Boolean(
      item &&
        actor.userId &&
        (actor.roleCode === "ADMIN" || actor.roleCode === "OPS" || item.publishUserId === actor.userId)
    ),
    canEdit: isOwnerOrAdmin && has(ACTION.UPDATE),
    canDelete: isOwnerOrAdmin && has(ACTION.DELETE)
  };
}

export type AnnouncementFormValues = {
  title?: string;
  content?: string;
  pinned?: boolean;
  targetRoles?: string[];
  effectiveRange?: [Dayjs | null | undefined, Dayjs | null | undefined] | null;
};

export function announcementFormValues(item?: AnnouncementItem | null): AnnouncementFormValues {
  if (!item) {
    return { title: "", content: "", pinned: false, targetRoles: [], effectiveRange: undefined };
  }
  const from = item.effectiveFrom ? dayjs(item.effectiveFrom) : null;
  const to = item.effectiveTo ? dayjs(item.effectiveTo) : null;
  return {
    title: item.title,
    content: item.content,
    pinned: item.pinned,
    targetRoles: item.targetRoles,
    effectiveRange: from || to ? [from, to] : undefined
  };
}

export function buildAnnouncementPayload(values: AnnouncementFormValues): AnnouncementSaveInput {
  const range = values.effectiveRange;
  const from = range?.[0] ? range[0].startOf("day") : null;
  const to = range?.[1] ? range[1].endOf("day") : null;
  if (from && to && from.valueOf() > to.valueOf()) {
    throw new Error("生效期止期必须晚于或等于起期");
  }
  return {
    title: (values.title ?? "").trim(),
    content: (values.content ?? "").trim(),
    pinned: Boolean(values.pinned),
    targetRoles: Array.isArray(values.targetRoles) ? values.targetRoles : [],
    effectiveFrom: from ? from.toISOString() : null,
    effectiveTo: to ? to.toISOString() : null
  };
}

type NormalizedApiError = {
  message: string;
  errorCode?: string;
  details?: unknown;
};

/** 将后端 API 字段名映射为表单字段, 供 applyApiFormError 精准回填到控件。 */
export function normalizeAnnouncementApiError(error: unknown): NormalizedApiError {
  const obj =
    error && typeof error === "object" ? (error as Record<string, unknown>) : ({} as Record<string, unknown>);
  const message = typeof obj.message === "string" ? obj.message : "";
  const errorCode = typeof obj.errorCode === "string" ? obj.errorCode : undefined;
  let details = Array.isArray(obj.details)
    ? obj.details.map((raw) => {
        if (!raw || typeof raw !== "object") return raw;
        const item = raw as Record<string, unknown>;
        const path = Array.isArray(item.path) ? item.path : [];
        if (path[0] === "effectiveFrom" || path[0] === "effectiveTo") {
          return { ...item, path: ["effectiveRange"] };
        }
        return item;
      })
    : undefined;
  if ((!details || details.length === 0) && /生效期|effective(To|From)/i.test(message)) {
    details = [{ path: ["effectiveRange"], message }];
  }
  return {
    message,
    ...(errorCode ? { errorCode } : {}),
    ...(details ? { details } : {})
  };
}
