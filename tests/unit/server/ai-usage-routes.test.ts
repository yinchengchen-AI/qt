import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from '@/lib/shared/permissions';
import type { SessionUser } from '@/lib/types/session';
import type { BudgetStatus } from '@/server/services/ai/budget';
import type { AiUsageDashboardResult } from '@/server/services/ai/usage';
import { exportAiUsageLogs } from '@/server/services/ai/usage';
import { GET as usageGET } from '@/app/api/admin/ai-usage/route';
import { GET as exportGET } from '@/app/api/admin/ai-usage/export/route';
import { GET as budgetGET } from '@/app/api/admin/ai-usage/budget/route';

type WhereInput = {
  AND?: WhereInput | WhereInput[];
  OR?: WhereInput[];
  createdAt?: { gte?: Date; lte?: Date; lt?: Date };
  userId?: string | { in?: string[] };
  id?: string | { in?: string[] };
  usageLogId?: { in?: string[] };
  feature?: string;
  model?: string;
  status?: string;
  cacheHit?: boolean;
  feedback?: string | null;
  errorMessage?: { startsWith?: string };
  name?: { contains?: string };
  employeeNo?: { contains?: string };
};

type FindArgs = {
  where?: WhereInput;
  select?: Record<string, boolean>;
  orderBy?: Array<Record<string, string>> | Record<string, string>;
  skip?: number;
  take?: number;
};

type AggregateArgs = {
  where?: WhereInput;
  _sum?: Record<string, boolean>;
  _avg?: Record<string, boolean>;
};

type LogRow = {
  id: string;
  createdAt: Date;
  feature: string;
  model: string;
  requestedModel: string | null;
  userId: string;
  status: string;
  cacheHit: boolean;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  costEstimate: number | null;
  latencyMs: number;
  feedback: string | null;
  feedbackAt: Date | null;
  errorMessage: string | null;
  requestId: string | null;
  [key: string]: unknown;
};

const sessionMock = vi.hoisted(() => ({ user: null as SessionUser | null }));

const mocks = vi.hoisted(() => ({
  dailyFindMany: vi.fn<(args?: FindArgs) => Promise<Array<Record<string, unknown>>>>(),
  logFindMany: vi.fn<(args?: FindArgs) => Promise<Array<Record<string, unknown>>>>(),
  logFindFirst: vi.fn<(args?: FindArgs) => Promise<Record<string, unknown> | null>>(),
  logAggregate: vi.fn<
    (args?: AggregateArgs) => Promise<{ _sum: Record<string, number>; _avg: Record<string, number | null> }>
  >(),
  logCount: vi.fn<(args?: { where?: WhereInput }) => Promise<number>>(),
  taskFindMany: vi.fn<(args?: FindArgs) => Promise<Array<Record<string, unknown>>>>(),
  userFindMany: vi.fn<(args?: FindArgs) => Promise<Array<Record<string, unknown>>>>(),
  configEnsureFresh: vi.fn<() => Promise<void>>(),
  configGet: vi.fn<(key: string) => unknown>(),
}));

vi.mock('@/server/auth/session', () => ({
  requireSession: vi.fn(async () => {
    if (!sessionMock.user) {
      const { ApiError } = await import('@/server/http/api');
      const { ERROR_CODES } = await import('@/lib/types/errors');
      throw new ApiError(ERROR_CODES.UNAUTHORIZED, '请先登录', 401);
    }
    return sessionMock.user;
  }),
}));

vi.mock('@/server/db/prisma', () => ({
  prisma: {
    aiUsageDailyStat: { findMany: mocks.dailyFindMany },
    aiUsageLog: {
      findMany: mocks.logFindMany,
      findFirst: mocks.logFindFirst,
      aggregate: mocks.logAggregate,
      count: mocks.logCount,
    },
    aiTask: { findMany: mocks.taskFindMany },
    user: { findMany: mocks.userFindMany },
  },
}));

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: mocks.configEnsureFresh,
  getConfig: mocks.configGet,
}));

const users = [
  { id: 'u-1', name: '张三', employeeNo: 'E001' },
  { id: 'u-2', name: '李四', employeeNo: 'E002' },
];

let logs: LogRow[] = [];
let tasks: Array<Record<string, unknown>> = [];
let configs: Map<string, unknown> = new Map();

function matchesWhere(row: Record<string, unknown>, where?: WhereInput): boolean {
  if (!where) return true;
  if (where.AND) {
    const list = Array.isArray(where.AND) ? where.AND : [where.AND];
    if (!list.every((w) => matchesWhere(row, w))) return false;
  }
  if (where.OR && !where.OR.some((w) => matchesWhere(row, w))) return false;
  if (where.feature !== undefined && row.feature !== where.feature) return false;
  if (where.model !== undefined && row.model !== where.model) return false;
  if (where.status !== undefined && row.status !== where.status) return false;
  if (where.cacheHit !== undefined && row.cacheHit !== where.cacheHit) return false;
  if (where.feedback !== undefined && row.feedback !== where.feedback) return false;
  if (where.userId !== undefined) {
    if (typeof where.userId === 'string') {
      if (row.userId !== where.userId) return false;
    } else if (where.userId.in && !where.userId.in.includes(String(row.userId))) {
      return false;
    }
  }
  if (where.id !== undefined) {
    if (typeof where.id === 'string') {
      if (row.id !== where.id) return false;
    } else if (where.id.in && !where.id.in.includes(String(row.id))) {
      return false;
    }
  }
  if (where.usageLogId?.in && !where.usageLogId.in.includes(String(row.usageLogId))) return false;
  if (where.createdAt) {
    const t = row.createdAt instanceof Date ? row.createdAt.getTime() : 0;
    if (where.createdAt.gte && t < where.createdAt.gte.getTime()) return false;
    if (where.createdAt.lte && t > where.createdAt.lte.getTime()) return false;
    if (where.createdAt.lt && t >= where.createdAt.lt.getTime()) return false;
  }
  if (where.errorMessage?.startsWith !== undefined) {
    if (typeof row.errorMessage !== 'string' || !row.errorMessage.startsWith(where.errorMessage.startsWith)) {
      return false;
    }
  }
  if (where.name?.contains !== undefined) {
    if (typeof row.name !== 'string' || !row.name.toLowerCase().includes(where.name.contains.toLowerCase())) {
      return false;
    }
  }
  if (where.employeeNo?.contains !== undefined) {
    if (typeof row.employeeNo !== 'string' || !row.employeeNo.toLowerCase().includes(where.employeeNo.contains.toLowerCase())) {
      return false;
    }
  }
  return true;
}

function project(row: Record<string, unknown>, select?: Record<string, boolean>): Record<string, unknown> {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(select)) {
    if (v) out[k] = row[k];
  }
  return out;
}

function makeLog(over: Partial<LogRow>): LogRow {
  return {
    id: `log-${Math.random().toString(36).slice(2, 10)}`,
    createdAt: new Date(),
    feature: 'F1',
    model: 'M1',
    requestedModel: 'M1',
    userId: 'u-1',
    status: 'SUCCESS',
    cacheHit: false,
    promptTokens: 10,
    completionTokens: 5,
    promptCacheHitTokens: 0,
    reasoningTokens: 0,
    billedPages: 0,
    costEstimate: 0.01,
    latencyMs: 100,
    feedback: null,
    feedbackAt: null,
    errorMessage: null,
    requestId: null,
    ...over,
  };
}

const makeUser = (roleCode: SessionUser['roleCode']): SessionUser => ({
  id: `${roleCode}-user`,
  employeeNo: `${roleCode}-no`,
  name: roleCode,
  email: `${roleCode}@example.com`,
  roleCode,
  permissions: [],
});

function installMocks() {
  mocks.dailyFindMany.mockResolvedValue([]);
  mocks.logFindMany.mockImplementation(async (args = {}) => {
    let rows = logs.filter((r) => matchesWhere(r, args.where));
    rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    if (args.skip !== undefined) rows = rows.slice(args.skip);
    if (args.take !== undefined) rows = rows.slice(0, args.take);
    return rows.map((r) => project(r, args.select));
  });
  mocks.logFindFirst.mockImplementation(async (args = {}) => {
    const rows = logs
      .filter((r) => matchesWhere(r, args.where))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return rows[0] ? project(rows[0], args.select) : null;
  });
  mocks.logCount.mockImplementation(async (args = {}) =>
    logs.filter((r) => matchesWhere(r, args?.where)).length,
  );
  mocks.logAggregate.mockImplementation(async (args = {}) => {
    const rows = logs.filter((r) => matchesWhere(r, args?.where));
    const _sum: Record<string, number> = {};
    for (const key of Object.keys(args?._sum ?? {})) {
      _sum[key] = rows.reduce((sum, r) => sum + Number(r[key] ?? 0), 0);
    }
    const _avg: Record<string, number | null> = {};
    for (const key of Object.keys(args?._avg ?? {})) {
      _avg[key] = rows.length > 0 ? rows.reduce((sum, r) => sum + Number(r[key] ?? 0), 0) / rows.length : null;
    }
    return { _sum, _avg };
  });
  mocks.taskFindMany.mockImplementation(async (args = {}) =>
    tasks.filter((t) => matchesWhere(t, args?.where)).map((t) => project(t, args?.select)),
  );
  mocks.userFindMany.mockImplementation(async (args = {}) => {
    const rows = users.filter((u) => matchesWhere(u as unknown as Record<string, unknown>, args?.where));
    return rows.map((u) => project(u as unknown as Record<string, unknown>, args?.select));
  });
  mocks.configEnsureFresh.mockResolvedValue(undefined);
  mocks.configGet.mockImplementation((key) => configs.get(key));
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetRuntimePermissionsForTests();
  sessionMock.user = makeUser('ADMIN');
  const feedbackTime = new Date(Date.now() - 120_000);
  logs = [
    makeLog({
      id: 'log-a',
      feature: 'F1',
      model: 'M1',
      userId: 'u-1',
      status: 'FAILURE',
      cacheHit: false,
      feedback: 'INACCURATE',
      feedbackAt: feedbackTime,
      costEstimate: 6.25,
      errorMessage: 'boom',
    }),
    makeLog({ id: 'log-b', feature: 'F1', model: 'M1', userId: 'u-2', cacheHit: true, costEstimate: 6.25 }),
  ];
  tasks = [];
  configs = new Map<string, unknown>([
    ['ai.monthlyBudgetUsd', '100'],
    ['ai.budgetMode', 'WARN'],
    ['ai.budgetWarnPercent', 80],
  ]);
  installMocks();
});

afterEach(() => {
  _resetRuntimePermissionsForTests();
});

describe('GET /api/admin/ai-usage', () => {
  it('未登录返回 401，未授 AI_USAGE.READ 返回 403（旧 OPERATION_LOG 权限不放行）', async () => {
    sessionMock.user = null;
    const unauth = await usageGET(new Request('http://localhost/api/admin/ai-usage'));
    expect(unauth.status).toBe(401);

    sessionMock.user = makeUser('SALES');
    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    const forbidden = await usageGET(new Request('http://localhost/api/admin/ai-usage'));
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).code).toBe(403);
  });

  it('有 AI_USAGE.READ 时透传 model/userId/cacheHit/status/feedback 与分页并返回看板结构', async () => {
    sessionMock.user = makeUser('SALES');
    setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    const qs = new URLSearchParams({
      page: '2',
      pageSize: '5',
      feature: 'F1',
      model: 'M1',
      userId: 'u-1',
      status: 'FAILURE',
      cacheHit: 'false',
      feedback: 'INACCURATE',
      from: '2026-12-01T00:00:00.000Z',
      to: '2099-12-31T23:59:59.999Z',
    });
    const res = await usageGET(new Request(`http://localhost/api/admin/ai-usage?${qs}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: AiUsageDashboardResult };
    expect(body.code).toBe(0);
    expect(body.data).toMatchObject({
      total: 1,
      page: 2,
      pageSize: 5,
      summary: expect.objectContaining({ totalCalls: 1, failureCount: 1 }),
      budget: expect.objectContaining({ monthlyBudgetUsd: 100 }),
    });
    expect(Array.isArray(body.data.trend)).toBe(true);
    expect(Array.isArray(body.data.byFeature)).toBe(true);
    expect(Array.isArray(body.data.byUser)).toBe(true);
    expect(Array.isArray(body.data.byModel)).toBe(true);

    const listCall = mocks.logFindMany.mock.calls
      .map(([args]) => args ?? {})
      .find((args) => args.select?.id && args.skip !== undefined);
    expect(listCall?.skip).toBe(5);
    expect(listCall?.take).toBe(5);
    expect(listCall?.where).toMatchObject({
      feature: 'F1',
      model: 'M1',
      userId: { in: ['u-1'] },
      status: 'FAILURE',
      cacheHit: false,
      feedback: 'INACCURATE',
    });
  });

  it('userKeyword 解析为 userIds 后过滤明细与看板，无命中返回空集', async () => {
    const res = await usageGET(new Request('http://localhost/api/admin/ai-usage?userKeyword=E002'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: AiUsageDashboardResult };
    expect(body.data.total).toBe(1);
    const listCall = mocks.logFindMany.mock.calls
      .map(([args]) => args ?? {})
      .find((args) => args.select?.id);
    expect(listCall?.where).toMatchObject({ userId: { in: ['u-2'] } });

    const none = await usageGET(new Request('http://localhost/api/admin/ai-usage?userKeyword=__missing__'));
    expect(none.status).toBe(200);
    const noneBody = (await none.json()) as { data: AiUsageDashboardResult };
    expect(noneBody.data.total).toBe(0);
    expect(noneBody.data.summary.totalCalls).toBe(0);
  });

  it('非法 cacheHit 或 status 返回 400 且不查业务数据', async () => {
    const badCache = await usageGET(new Request('http://localhost/api/admin/ai-usage?cacheHit=yes'));
    expect(badCache.status).toBe(400);
    const badStatus = await usageGET(new Request('http://localhost/api/admin/ai-usage?status=UNKNOWN'));
    expect(badStatus.status).toBe(400);
    expect(mocks.logFindMany).not.toHaveBeenCalled();
  });
});

describe('GET /api/admin/ai-usage/budget', () => {
  it('无 AI_USAGE.READ 返回 403，仅有 OPERATION_LOG.READ 同样拒绝', async () => {
    sessionMock.user = makeUser('SALES');
    const defaultDenied = await budgetGET(new Request('http://localhost/api/admin/ai-usage/budget'));
    expect(defaultDenied.status).toBe(403);

    setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
    const opLogDenied = await budgetGET(new Request('http://localhost/api/admin/ai-usage/budget'));
    expect(opLogDenied.status).toBe(403);
    expect(mocks.logAggregate).not.toHaveBeenCalled();
  });

  it('有 AI_USAGE.READ 返回真实 BudgetStatus 轻量结构', async () => {
    sessionMock.user = makeUser('SALES');
    setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    logs.push(
      makeLog({ status: 'FAILURE', costEstimate: null, errorMessage: 'AI_BUDGET_EXCEEDED: a' }),
      makeLog({ status: 'FAILURE', costEstimate: null, errorMessage: 'AI_BUDGET_EXCEEDED: b' }),
    );
    const res = await budgetGET(new Request('http://localhost/api/admin/ai-usage/budget'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: BudgetStatus };
    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      monthlyBudgetUsd: 100,
      usedUsd: 12.5,
      percent: 12.5,
      mode: 'WARN',
      warnPercent: 80,
      blockedCountThisMonth: 2,
    });
  });
});

describe('AI 用量导出 service 与 GET /api/admin/ai-usage/export', () => {
  it('exportAiUsageLogs 直接调用时校验 AI_USAGE.EXPORT，并返回有效 xlsx buffer 与文件名', async () => {
    try {
      const sales = makeUser('SALES');
      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
      await expect(exportAiUsageLogs(sales, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });

      setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.EXPORT] }]);
      await expect(exportAiUsageLogs(sales, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });

      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.EXPORT] }]);
      const out = await exportAiUsageLogs(sales, { page: 1, pageSize: 20 });
      expect(out.fileName).toMatch(/^AI用量明细_\d{4}-\d{2}-\d{2}_\d{4}\.xlsx$/);
      expect(out.buffer).toBeInstanceOf(Uint8Array);
      expect(out.buffer.byteLength).toBeGreaterThan(0);
      expect(out.buffer[0]).toBe(0x50);
      expect(out.buffer[1]).toBe(0x4b);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });

  it('exportAiUsageLogs 使用 exportMaxRows 上限与完整筛选条件、不受分页 page/pageSize 限制', async () => {
    const prev = process.env.EXPORT_MAX_ROWS;
    process.env.EXPORT_MAX_ROWS = '1';
    try {
      const out = await exportAiUsageLogs(sessionMock.user!, {
        page: 3,
        pageSize: 50,
        feature: 'F1',
        model: 'M1',
        userId: 'u-1',
      });
      expect(out.buffer.byteLength).toBeGreaterThan(0);
      expect(mocks.logFindMany).toHaveBeenCalledTimes(1);
      const call = mocks.logFindMany.mock.calls[0]?.[0];
      expect(call?.take).toBe(1);
      expect(call?.skip ?? 0).toBe(0);
      expect(call?.where).toMatchObject({
        feature: 'F1',
        model: 'M1',
        userId: { in: ['u-1'] },
      });
    } finally {
      if (prev === undefined) delete process.env.EXPORT_MAX_ROWS;
      else process.env.EXPORT_MAX_ROWS = prev;
    }
  });

  it('导出路由校验 EXPORT 权限并返回 xlsx Content-Type、attachment Content-Disposition 与 no-store', async () => {
    sessionMock.user = makeUser('SALES');
    setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
    const denied = await exportGET(new Request('http://localhost/api/admin/ai-usage/export'));
    expect(denied.status).toBe(403);

    setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.EXPORT] }]);
    const res = await exportGET(
      new Request('http://localhost/api/admin/ai-usage/export?feature=F1&model=M1&userId=u-1&cacheHit=false'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const disposition = res.headers.get('Content-Disposition') ?? '';
    expect(disposition).toContain('attachment;');
    expect(disposition).toContain("filename*=UTF-8''");
    expect(decodeURIComponent(disposition)).toMatch(/AI用量明细_.*\.xlsx/);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);

    const call = mocks.logFindMany.mock.calls[0]?.[0];
    expect(call?.where).toMatchObject({
      feature: 'F1',
      model: 'M1',
      userId: { in: ['u-1'] },
      cacheHit: false,
    });

    const bad = await exportGET(new Request('http://localhost/api/admin/ai-usage/export?cacheHit=bad'));
    expect(bad.status).toBe(400);
  });
});
