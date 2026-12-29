export const TRASH_ENTITY_TYPES = [
  'Customer',
  'Contract',
  'Attachment',
  'Announcement',
] as const;

export type TrashEntityType = (typeof TRASH_ENTITY_TYPES)[number];
export type TrashEntityFilter = '' | TrashEntityType;

export type TrashItemView = {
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

export type TrashListCounts = Record<TrashEntityType, number>;

export type TrashListResultView = {
  list: TrashItemView[];
  total: number;
  page: number;
  pageSize: number;
  counts: TrashListCounts;
};

export type TrashConflictView = {
  field: 'contractNo' | 'unifiedSocialCreditCode';
  label: string;
  currentValue: string;
  suggestedValue: string;
};

export type TrashPreflightView = {
  entityType: string;
  id: string;
  label: string;
  canRestore: boolean;
  error?: string;
  conflicts: TrashConflictView[];
  parent?: {
    entityType: string;
    id: string;
    label: string;
    isDeleted: boolean;
  };
  requiresParentRestore?: boolean;
};

export type RestoreFormRuleInput = {
  canRestore: boolean;
  conflicts: Array<{ field: string; currentValue: string }>;
  requiresParentRestore?: boolean;
};

export type RestoreRequestOverrides = {
  contractNo?: string;
  unifiedSocialCreditCode?: string;
};

export type RestoreRequestItem = {
  entityType: string;
  id: string;
  overrides?: RestoreRequestOverrides;
  restoreWithParent?: boolean;
};

export type RestoreOverridesMap = Record<string, Record<string, string>>;
export type RestoreParentChecks = Record<string, boolean>;

export type TrashListQuery = {
  entityType: TrashEntityFilter;
  keyword: string;
  from?: string | null;
  to?: string | null;
  page: number;
  pageSize: number;
};

export function restoreItemKey(entityType: string, id: string): string {
  return `${entityType}:${id}`;
}

export function canSubmitRestore(
  item: RestoreFormRuleInput,
  overrides: Record<string, string>,
  restoreWithParent = false,
): boolean {
  if (!item.canRestore) return false;
  if (item.requiresParentRestore && !restoreWithParent) return false;
  for (const c of item.conflicts) {
    const v = overrides[c.field];
    if (v === undefined) return false;
    if (c.field === 'contractNo' && !v.trim()) return false;
  }
  return true;
}

export function createRestoreFormState(items: readonly TrashPreflightView[]): {
  overridesMap: RestoreOverridesMap;
  parentChecks: RestoreParentChecks;
} {
  const overridesMap: RestoreOverridesMap = {};
  const parentChecks: RestoreParentChecks = {};
  for (const item of items) {
    const key = restoreItemKey(item.entityType, item.id);
    const overrides: Record<string, string> = {};
    for (const conflict of item.conflicts) {
      overrides[conflict.field] = conflict.suggestedValue;
    }
    overridesMap[key] = overrides;
    parentChecks[key] = Boolean(item.requiresParentRestore);
  }
  return { overridesMap, parentChecks };
}

export function canSubmitRestoreBatch(
  items: readonly TrashPreflightView[],
  overridesMap: RestoreOverridesMap,
  parentChecks: RestoreParentChecks,
): boolean {
  const restorableItems = items.filter((item) => item.canRestore);
  if (restorableItems.length === 0) return false;
  return restorableItems.every((item) => {
    const key = restoreItemKey(item.entityType, item.id);
    return canSubmitRestore(
      item,
      overridesMap[key] ?? {},
      parentChecks[key] ?? false,
    );
  });
}

/**
 * 构造可恢复项的请求参数。调用方需先用 canSubmitRestoreBatch 守门，
 * 确保合同号非空且连带父级勾选状态满足 canSubmitRestore。
 */
export function buildRestoreRequestItems(
  items: readonly TrashPreflightView[],
  overridesMap: RestoreOverridesMap,
  parentChecks: RestoreParentChecks,
): RestoreRequestItem[] {
  const requestItems: RestoreRequestItem[] = [];
  for (const item of items) {
    if (!item.canRestore) continue;
    const key = restoreItemKey(item.entityType, item.id);
    const formOverrides = overridesMap[key] ?? {};
    const overrides: RestoreRequestOverrides = {};

    const rawContractNo = formOverrides.contractNo;
    if (typeof rawContractNo === 'string') {
      const trimmedContractNo = rawContractNo.trim();
      if (trimmedContractNo) overrides.contractNo = trimmedContractNo;
    }

    const hasCreditCodeConflict = item.conflicts.some(
      (conflict) => conflict.field === 'unifiedSocialCreditCode',
    );
    const rawCreditCode = formOverrides.unifiedSocialCreditCode;
    if (hasCreditCodeConflict && typeof rawCreditCode === 'string') {
      overrides.unifiedSocialCreditCode = rawCreditCode.trim();
    }

    const requestItem: RestoreRequestItem = {
      entityType: item.entityType,
      id: item.id,
    };
    if (Object.keys(overrides).length > 0) {
      requestItem.overrides = overrides;
    }
    if (item.requiresParentRestore) {
      requestItem.restoreWithParent = parentChecks[key] ?? false;
    }
    requestItems.push(requestItem);
  }
  return requestItems;
}

export function buildTrashListUrl(query: TrashListQuery): string {
  const params = new URLSearchParams();
  if (query.entityType) params.set('entityType', query.entityType);
  const keyword = query.keyword.trim();
  if (keyword) params.set('keyword', keyword);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  params.set('page', String(query.page));
  params.set('pageSize', String(query.pageSize));
  return `/api/admin/trash?${params.toString()}`;
}
