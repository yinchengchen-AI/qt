import dayjs from 'dayjs';

// dayjs / ISO 字符串 / Date 统一转 ISO；非法值回退 undefined
function toIso(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  const d = dayjs.isDayjs(v) ? v : dayjs(v as string);
  return d.isValid() ? d.toISOString() : undefined;
}

// 从搜索表单值组装查询串（表格请求与 Excel 导出共用，纯函数）
export function buildQuery(
  values: Record<string, unknown>,
  page: number,
  pageSize: number,
  sort?: { sortBy?: string; sortOrder?: 'asc' | 'desc' },
): URLSearchParams {
  const qs = new URLSearchParams();
  qs.set('page', String(page));
  qs.set('pageSize', String(pageSize));
  if (values.entity) qs.set('entity', String(values.entity));
  if (values.action) qs.set('action', String(values.action));
  if (values.actorId) qs.set('actorId', String(values.actorId));
  if (values.ip) qs.set('ip', String(values.ip));
  if (values.status) qs.set('status', String(values.status));
  if (values.keyword) qs.set('keyword', String(values.keyword));
  if (values.requestId) qs.set('requestId', String(values.requestId));
  if (values.preset && values.preset !== 'all') qs.set('preset', String(values.preset));
  const from = toIso(values.from);
  const to = toIso(values.to);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (sort?.sortBy) qs.set('sortBy', sort.sortBy);
  if (sort?.sortOrder) qs.set('sortOrder', sort.sortOrder);
  return qs;
}
