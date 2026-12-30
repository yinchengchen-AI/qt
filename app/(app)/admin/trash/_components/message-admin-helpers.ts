import dayjs from 'dayjs';

export type MessageMode = 'archive' | 'recycle';
export type MaintenanceTask = 'message-archive' | 'message-recycle-purge';

export type UserMini = {
  id: string;
  employeeNo: string;
  name: string;
};

export type RetentionRules = {
  archiveAfterReadDays: number;
  purgeDeletedAfterDays: number;
  purgeNext7DaysCount: number;
  overduePurgeCount: number;
  archivePendingEstimate: number;
};

export type PermissionLike = {
  resource: string;
  actions: readonly string[];
};

export type MessagePanelCapabilities = {
  canRead: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canAdjustRetention: boolean;
  showRowSelection: boolean;
  showActionColumn: boolean;
};

export type MaintenanceNotice = {
  type: 'success' | 'info' | 'warning' | 'error';
  text: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasPermissionAction(
  permissions: readonly PermissionLike[] | null | undefined,
  resource: string,
  action: string,
): boolean {
  return (permissions ?? []).some(
    (permission) =>
      permission.resource === resource && permission.actions.includes(action),
  );
}

export function getMessagePanelCapabilities(
  permissions: readonly PermissionLike[] | null | undefined,
  mode: MessageMode,
): MessagePanelCapabilities {
  const canRead = hasPermissionAction(permissions, 'SYSTEM_DATA', 'READ');
  const canUpdate = hasPermissionAction(permissions, 'SYSTEM_DATA', 'UPDATE');
  const canDelete = hasPermissionAction(permissions, 'SYSTEM_DATA', 'DELETE');
  const canAdjustRetention =
    hasPermissionAction(permissions, 'SYSTEM_CONFIG', 'READ') &&
    hasPermissionAction(permissions, 'SYSTEM_CONFIG', 'UPDATE');
  const canSelect =
    mode === 'archive' ? canUpdate : canUpdate || canDelete;
  return {
    canRead,
    canUpdate,
    canDelete,
    canAdjustRetention,
    showRowSelection: canSelect,
    showActionColumn: canSelect,
  };
}

function positiveInt(value: unknown, fallback: number, max?: number): number {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 1) return fallback;
  const integer = Math.floor(numeric);
  return max === undefined ? integer : Math.min(max, integer);
}

function normalizeTypes(value: unknown): string {
  const rawItems = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const items = rawItems
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
  return Array.from(new Set(items)).join(',');
}

export function buildMessageListUrl(input: {
  mode: MessageMode;
  page?: unknown;
  pageSize?: unknown;
  receiverUserId?: unknown;
  month?: unknown;
  types?: unknown;
  q?: unknown;
}): string {
  const search = new URLSearchParams();
  search.set('page', String(positiveInt(input.page, 1)));
  search.set('pageSize', String(positiveInt(input.pageSize, 20, 100)));
  search.set('mode', input.mode);

  if (typeof input.receiverUserId === 'string') {
    const receiver = input.receiverUserId.trim();
    if (receiver) search.set('receiverUserId', receiver.slice(0, 64));
  }
  if (
    input.mode === 'archive' &&
    typeof input.month === 'string' &&
    /^\d{4}-\d{2}$/.test(input.month)
  ) {
    search.set('month', input.month);
  }
  const types = normalizeTypes(input.types);
  if (types) search.set('types', types);
  if (typeof input.q === 'string') {
    const keyword = input.q.trim().slice(0, 100);
    if (keyword) search.set('q', keyword);
  }
  return `/api/admin/messages-archive?${search.toString()}`;
}

export function normalizeUsersPayload(raw: unknown): UserMini[] {
  const source = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.list)
      ? raw.list
      : [];
  const users: UserMini[] = [];
  for (const item of source) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id) continue;
    users.push({
      id: item.id,
      employeeNo: typeof item.employeeNo === 'string' ? item.employeeNo : '',
      name: typeof item.name === 'string' ? item.name : '',
    });
  }
  return users;
}

export function isRetentionRules(value: unknown): value is RetentionRules {
  if (!isRecord(value)) return false;
  const keys: Array<keyof RetentionRules> = [
    'archiveAfterReadDays',
    'purgeDeletedAfterDays',
    'purgeNext7DaysCount',
    'overduePurgeCount',
    'archivePendingEstimate',
  ];
  return keys.every(
    (key) => typeof value[key] === 'number' && Number.isFinite(value[key]),
  );
}

export function getMaintenanceNotice(
  task: MaintenanceTask,
  payload: unknown,
): MaintenanceNotice {
  if (!isRecord(payload) || payload.code !== 0) {
    const errorText =
      isRecord(payload) &&
      typeof payload.message === 'string' &&
      payload.message
        ? payload.message
        : '执行失败';
    return { type: 'error', text: errorText };
  }

  const data = isRecord(payload.data) ? payload.data : null;
  const jobRun = data && isRecord(data.jobRun) ? data.jobRun : null;
  if (!data || data.skipped === true || !jobRun) {
    const reason =
      data && typeof data.reason === 'string' && data.reason
        ? data.reason
        : '已有同名任务正在运行';
    return { type: 'info', text: `本次未执行：${reason}` };
  }

  const status = jobRun.status;
  const created =
    typeof jobRun.created === 'number' && Number.isFinite(jobRun.created)
      ? jobRun.created
      : 0;
  const updated =
    typeof jobRun.updated === 'number' && Number.isFinite(jobRun.updated)
      ? jobRun.updated
      : 0;
  const errorMessage =
    typeof jobRun.errorMessage === 'string' ? jobRun.errorMessage : '';

  if (status === 'SUCCESS') {
    return {
      type: 'success',
      text:
        task === 'message-archive'
          ? `归档完成，本次归档 ${created} 条`
          : `清理完成，本次清除 ${updated} 条`,
    };
  }
  if (status === 'PARTIAL') {
    return { type: 'warning', text: `任务部分完成：${errorMessage}` };
  }
  return { type: 'error', text: errorMessage || '任务执行失败' };
}

export function getRecycleExpiry(
  deletedAt: string,
  retentionDays: number,
  now: Date = new Date(),
): { dateText: string; expiringSoon: boolean } {
  const deleted = dayjs(deletedAt);
  if (!deleted.isValid()) return { dateText: '—', expiringSoon: false };
  const days = Number.isFinite(retentionDays) ? retentionDays : 30;
  const due = deleted.add(days, 'day');
  const diffMs = due.valueOf() - now.getTime();
  return {
    dateText: due.format('YYYY-MM-DD'),
    expiringSoon: diffMs <= 3 * 86_400_000,
  };
}
