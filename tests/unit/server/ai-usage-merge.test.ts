import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from '@/lib/shared/permissions';
import { SYSTEM_USER_ID } from '@/lib/shared/system';
import { businessDateParts, businessDayStart, businessIsoDate, startOfBusinessDay } from '@/lib/shared/business-date';
import type { SessionUser } from '@/lib/types/session';
import { aiFeatureLabel } from '@/lib/shared/ai-feature';
import {
  buildAiUsageWhere,
  buildTrend,
  exportAiUsageLogs,
  factsFromDailyStats,
  factsFromUsageLogs,
  fetchFactsForRange,
  getAiUsageDashboard,
  groupFacts,
  listAiUsageLogs,
  summarizeFacts,
  type UsageFact,
} from '@/server/services/ai/usage';

type WhereInput = {
  AND?: WhereInput | WhereInput[];
  OR?: WhereInput[];
  date?: string | { in?: string[] };
  createdAt?: { gte?: Date; lte?: Date; lt?: Date; gt?: Date };
  userId?: string | { in?: string[] };
  usageLogId?: string | { in?: string[] } | null;
  id?: string | { in?: string[] };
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
  distinct?: string[];
};

type AggregateArgs = {
  where?: WhereInput;
  _sum?: Record<string, boolean>;
  _avg?: Record<string, boolean>;
};

type DailyFixture = {
  id: string;
  date: string;
  feature: string;
  model: string;
  userId: string;
  callCount: number;
  successCount: number;
  cacheHitCount: number;
  nonCacheCount: number;
  nonCacheSuccessCount: number;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  costEstimate: number | string;
  latencySumMs: number;
  helpfulCount: number;
  inaccurateCount: number;
  [key: string]: unknown;
};

type LogFixture = {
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
  costEstimate: number | string | null;
  latencyMs: number;
  feedback: string | null;
  feedbackAt: Date | null;
  errorMessage: string | null;
  requestId: string | null;
  [key: string]: unknown;
};

type TaskFixture = {
  id: string;
  usageLogId: string | null;
  status: string;
  kind: string;
  stage: string | null;
  entityType: string | null;
  entityId: string | null;
  [key: string]: unknown;
};

type UserFixture = { id: string; name: string; employeeNo: string };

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

function matchIdOrRef(actual: unknown, cond: string | { in?: string[] } | null | undefined): boolean {
  if (cond === undefined) return true;
  if (cond === null || typeof cond === 'string') return actual === cond;
  return cond.in ? cond.in.includes(String(actual)) : true;
}

function matchesWhere(row: Record<string, unknown>, where?: WhereInput): boolean {
  if (!where) return true;
  if (where.AND) {
    const list = Array.isArray(where.AND) ? where.AND : [where.AND];
    if (!list.every((w) => matchesWhere(row, w))) return false;
  }
  if (where.OR && !where.OR.some((w) => matchesWhere(row, w))) return false;
  if (where.date !== undefined) {
    const cond = where.date;
    if (typeof cond === 'string' ? row.date !== cond : cond.in && !cond.in.includes(String(row.date))) {
      return false;
    }
  }
  if (!matchIdOrRef(row.userId, where.userId)) return false;
  if (!matchIdOrRef(row.usageLogId, where.usageLogId)) return false;
  if (!matchIdOrRef(row.id, where.id)) return false;
  if (where.feature !== undefined && row.feature !== where.feature) return false;
  if (where.model !== undefined && row.model !== where.model) return false;
  if (where.status !== undefined && row.status !== where.status) return false;
  if (where.cacheHit !== undefined && row.cacheHit !== where.cacheHit) return false;
  if (where.feedback !== undefined && row.feedback !== where.feedback) return false;
  if (where.createdAt) {
    const t = row.createdAt instanceof Date ? row.createdAt.getTime() : 0;
    if (where.createdAt.gte && t < where.createdAt.gte.getTime()) return false;
    if (where.createdAt.lte && t > where.createdAt.lte.getTime()) return false;
    if (where.createdAt.lt && t >= where.createdAt.lt.getTime()) return false;
    if (where.createdAt.gt && t <= where.createdAt.gt.getTime()) return false;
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
    const no = typeof row.employeeNo === 'string' ? row.employeeNo.toLowerCase() : '';
    if (!no.includes(where.employeeNo.contains.toLowerCase())) return false;
  }
  return true;
}

function projectRow(row: Record<string, unknown>, select?: Record<string, boolean>): Record<string, unknown> {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [key, enabled] of Object.entries(select)) {
    if (enabled) out[key] = row[key];
  }
  return out;
}

function sortRows<T extends Record<string, unknown>>(rows: T[], orderBy?: FindArgs['orderBy']): T[] {
  const out = [...rows];
  const orders = orderBy ? (Array.isArray(orderBy) ? orderBy : [orderBy]) : [];
  for (const order of [...orders].reverse()) {
    const entry = Object.entries(order)[0];
    if (!entry) continue;
    const [key, dir] = entry;
    out.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (av instanceof Date && bv instanceof Date) {
        return (dir === 'asc' ? 1 : -1) * (av.getTime() - bv.getTime());
      }
      if (typeof av === 'string' && typeof bv === 'string') {
        return (dir === 'asc' ? 1 : -1) * av.localeCompare(bv);
      }
      return 0;
    });
  }
  return out;
}

const dbState: {
  daily: DailyFixture[];
  logs: LogFixture[];
  tasks: TaskFixture[];
  users: UserFixture[];
  configs: Map<string, unknown>;
} = {
  daily: [],
  logs: [],
  tasks: [],
  users: [],
  configs: new Map(),
};

function installPrismaMockBehavior() {
  mocks.dailyFindMany.mockImplementation(async (args = {}) => {
    let rows = dbState.daily.filter((r) => matchesWhere(r, args.where));
    if (args.distinct?.includes('date')) {
      const seen = new Set<string>();
      rows = rows.filter((r) => {
        if (seen.has(r.date)) return false;
        seen.add(r.date);
        return true;
      });
    }
    return rows.map((r) => projectRow(r, args.select));
  });
  mocks.logFindMany.mockImplementation(async (args = {}) => {
    let rows = dbState.logs.filter((r) => matchesWhere(r, args.where));
    rows = sortRows(rows, args.orderBy);
    if (args.skip !== undefined) rows = rows.slice(args.skip);
    if (args.take !== undefined) rows = rows.slice(0, args.take);
    return rows.map((r) => projectRow(r, args.select));
  });
  mocks.logFindFirst.mockImplementation(async (args = {}) => {
    const rows = sortRows(dbState.logs.filter((r) => matchesWhere(r, args.where)), args.orderBy);
    return rows[0] ? projectRow(rows[0], args.select) : null;
  });
  mocks.logCount.mockImplementation(async (args = {}) =>
    dbState.logs.filter((r) => matchesWhere(r, args?.where)).length,
  );
  mocks.logAggregate.mockImplementation(async (args = {}) => {
    const rows = dbState.logs.filter((r) => matchesWhere(r, args?.where));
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
    dbState.tasks
      .filter((r) => matchesWhere(r, args?.where))
      .map((r) => projectRow(r, args?.select)),
  );
  mocks.userFindMany.mockImplementation(async (args = {}) =>
    dbState.users
      .filter((r) => matchesWhere(r as unknown as Record<string, unknown>, args?.where))
      .map((r) => projectRow(r as unknown as Record<string, unknown>, args?.select)),
  );
  mocks.configEnsureFresh.mockImplementation(async () => {});
  mocks.configGet.mockImplementation((key: string) => dbState.configs.get(key));
}

const DAY_MS = 86_400_000;
const dayStart = (iso: string) =>
  businessDayStart(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10)));
const shiftIso = (iso: string, days: number) =>
  businessIsoDate(new Date(dayStart(iso).getTime() + days * DAY_MS));
const endOfDay = (iso: string) => new Date(dayStart(iso).getTime() + DAY_MS - 1);

let seq = 0;
const makeDaily = (over: Partial<DailyFixture>): DailyFixture => ({
  id: `daily-${++seq}`,
  date: '2026-12-01',
  feature: 'F1',
  model: 'M1',
  userId: 'u1',
  callCount: 1,
  successCount: 1,
  cacheHitCount: 0,
  nonCacheCount: 1,
  nonCacheSuccessCount: 1,
  promptTokens: 0,
  completionTokens: 0,
  promptCacheHitTokens: 0,
  reasoningTokens: 0,
  billedPages: 0,
  costEstimate: 0,
  latencySumMs: 0,
  helpfulCount: 0,
  inaccurateCount: 0,
  ...over,
});

const makeLog = (over: Partial<LogFixture>): LogFixture => ({
  id: `log-${++seq}`,
  createdAt: new Date('2026-12-20T04:00:00.000Z'),
  feature: 'F1',
  model: 'M1',
  requestedModel: 'M1',
  userId: 'u1',
  status: 'SUCCESS',
  cacheHit: false,
  promptTokens: 0,
  completionTokens: 0,
  promptCacheHitTokens: 0,
  reasoningTokens: 0,
  billedPages: 0,
  costEstimate: null,
  latencyMs: 0,
  feedback: null,
  feedbackAt: null,
  errorMessage: null,
  requestId: null,
  ...over,
});

const adminUser: SessionUser = {
  id: 'admin-1',
  employeeNo: 'A001',
  name: '管理员',
  email: 'admin@example.com',
  roleCode: 'ADMIN',
  permissions: [],
};

const salesUser: SessionUser = {
  ...adminUser,
  id: 'sales-1',
  roleCode: 'SALES',
};

const fact = (over: Partial<UsageFact>): UsageFact => ({
  date: '2026-12-20', feature: 'CONTRACT_PREFILL', model: 'deepseek-flash', userId: 'u1',
  callCount: 0, successCount: 0, cacheHitCount: 0, nonCacheCount: 0, nonCacheSuccessCount: 0,
  promptTokens: 0, completionTokens: 0, promptCacheHitTokens: 0, reasoningTokens: 0, billedPages: 0,
  costEstimate: 0, latencySumMs: 0, helpfulCount: 0, inaccurateCount: 0, ...over,
});

const EXPECTED_FACT_KEYS = [
  'billedPages',
  'cacheHitCount',
  'callCount',
  'completionTokens',
  'costEstimate',
  'date',
  'feature',
  'helpfulCount',
  'inaccurateCount',
  'latencySumMs',
  'model',
  'nonCacheCount',
  'nonCacheSuccessCount',
  'promptCacheHitTokens',
  'promptTokens',
  'reasoningTokens',
  'successCount',
  'userId',
];

beforeEach(() => {
  _resetRuntimePermissionsForTests();
  seq = 0;
  dbState.daily = [];
  dbState.logs = [];
  dbState.tasks = [];
  dbState.users = [];
  dbState.configs = new Map<string, unknown>([
    ['ai.monthlyBudgetUsd', '10'],
    ['ai.budgetMode', 'WARN'],
    ['ai.budgetWarnPercent', 80],
  ]);
  vi.clearAllMocks();
  installPrismaMockBehavior();
});

afterEach(() => {
  _resetRuntimePermissionsForTests();
});

describe('AI 日聚合与明细合并纯函数', () => {
  it('summarizeFacts 精确还原 13 项 summary 指标', () => {
    const s = summarizeFacts([
      fact({ callCount: 4, successCount: 3, cacheHitCount: 1, nonCacheCount: 3, nonCacheSuccessCount: 2, promptTokens: 100, completionTokens: 20, costEstimate: 0.5, latencySumMs: 4000, helpfulCount: 1 }),
    ]);
    expect(s).toMatchObject({
      totalCalls: 4, cacheHitCount: 1, cacheHitRate: 25, failureCount: 1,
      promptTokens: 100, completionTokens: 20, costEstimate: 0.5, avgLatencyMs: 1000,
      nonCacheSuccessRate: 67, helpfulCount: 1,
    });
  });

  it('buildTrend 补齐无数据日期为 0 并保持日期顺序', () => {
    const t = buildTrend([fact({ date: '2026-12-21', callCount: 2, costEstimate: 0.2 })], ['2026-12-20', '2026-12-21', '2026-12-22']);
    expect(t.map((x) => [x.date, x.callCount])).toEqual([['2026-12-20', 0], ['2026-12-21', 2], ['2026-12-22', 0]]);
  });

  it('groupFacts 计算成本占比并按成本降序', () => {
    const rows = groupFacts([
      fact({ userId: 'u1', costEstimate: 1, callCount: 1 }),
      fact({ userId: 'u2', costEstimate: 3, callCount: 3 }),
    ], 'user', new Map([['u1', { name: '张三', employeeNo: 'E1' }], ['u2', { name: '李四', employeeNo: 'E2' }]]));
    expect(rows[0]?.costEstimate).toBe(3);
    expect(rows[0]?.costShare).toBe(75);
  });

  it('factsFromDailyStats 转换 Decimal 为 number', () => {
    const rows = factsFromDailyStats([{ date: '2026-12-01', feature: 'F', model: 'M', userId: 'u', callCount: 1, successCount: 1, cacheHitCount: 0, nonCacheCount: 1, nonCacheSuccessCount: 1, promptTokens: 10, completionTokens: 2, promptCacheHitTokens: 0, reasoningTokens: 0, billedPages: 0, costEstimate: '0.123' as unknown as number, latencySumMs: 50, helpfulCount: 0, inaccurateCount: 0 }]);
    expect(rows[0]?.costEstimate).toBeCloseTo(0.123, 6);
  });

  it('UsageFact 精确为 18 个字段，summarizeFacts 覆盖全部 13 字段及浮点取整', () => {
    const facts = [
      fact({ callCount: 5, successCount: 4, cacheHitCount: 2, nonCacheCount: 3, nonCacheSuccessCount: 2, promptTokens: 120, completionTokens: 30, promptCacheHitTokens: 40, billedPages: 3, costEstimate: 0.1, latencySumMs: 1500, helpfulCount: 1, inaccurateCount: 1 }),
      fact({ callCount: 5, successCount: 5, cacheHitCount: 1, nonCacheCount: 4, nonCacheSuccessCount: 4, promptTokens: 80, completionTokens: 20, promptCacheHitTokens: 10, billedPages: 1, costEstimate: 0.2, latencySumMs: 1500, helpfulCount: 2, inaccurateCount: 0 }),
    ];
    expect(Object.keys(facts[0] ?? {}).sort()).toEqual(EXPECTED_FACT_KEYS);
    expect(summarizeFacts(facts)).toEqual({
      totalCalls: 10,
      cacheHitCount: 3,
      cacheHitRate: 30,
      failureCount: 1,
      promptTokens: 200,
      completionTokens: 50,
      costEstimate: 0.3,
      avgLatencyMs: 300,
      billedPages: 4,
      promptCacheHitTokens: 50,
      nonCacheSuccessRate: 86,
      helpfulCount: 3,
      inaccurateCount: 1,
    });
    expect(summarizeFacts([])).toEqual({
      totalCalls: 0,
      cacheHitCount: 0,
      cacheHitRate: 0,
      failureCount: 0,
      promptTokens: 0,
      completionTokens: 0,
      costEstimate: 0,
      avgLatencyMs: 0,
      billedPages: 0,
      promptCacheHitTokens: 0,
      nonCacheSuccessRate: 0,
      helpfulCount: 0,
      inaccurateCount: 0,
    });
  });

  it('factsFromUsageLogs 按东八区业务日 + feature/model/userId 分桶并正确累计明细指标', () => {
    const rows = factsFromUsageLogs([
      { createdAt: new Date('2026-12-20T01:00:00.000Z'), feature: 'F1', model: 'M1', userId: 'u1', status: 'SUCCESS', cacheHit: false, promptTokens: 100, completionTokens: 20, promptCacheHitTokens: 0, reasoningTokens: 5, billedPages: 0, costEstimate: '0.1', latencyMs: 200, feedback: 'HELPFUL' },
      { createdAt: new Date('2026-12-19T17:30:00.000Z'), feature: 'F1', model: 'M1', userId: 'u1', status: 'FAILURE', cacheHit: true, promptTokens: 10, completionTokens: 0, promptCacheHitTokens: 10, reasoningTokens: 0, billedPages: 0, costEstimate: null, latencyMs: 50, feedback: 'INACCURATE' },
      { createdAt: new Date('2026-12-19T15:59:59.000Z'), feature: 'F1', model: 'M1', userId: 'u1', status: 'SUCCESS', cacheHit: false, promptTokens: 1, completionTokens: 2, promptCacheHitTokens: 0, reasoningTokens: 0, billedPages: 2, costEstimate: 0.2, latencyMs: 100, feedback: null },
    ]);
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(EXPECTED_FACT_KEYS);
    const day20 = rows.find((r) => r.date === '2026-12-20');
    expect(day20).toEqual({
      date: '2026-12-20',
      feature: 'F1',
      model: 'M1',
      userId: 'u1',
      callCount: 2,
      successCount: 1,
      cacheHitCount: 1,
      nonCacheCount: 1,
      nonCacheSuccessCount: 1,
      promptTokens: 110,
      completionTokens: 20,
      promptCacheHitTokens: 10,
      reasoningTokens: 5,
      billedPages: 0,
      costEstimate: 0.1,
      latencySumMs: 250,
      helpfulCount: 1,
      inaccurateCount: 1,
    });
    expect(rows.find((r) => r.date === '2026-12-19')?.costEstimate).toBe(0.2);
  });

  it('buildTrend 汇总当日多桶调用/成功/缓存/成本/Token', () => {
    const trend = buildTrend(
      [
        fact({ date: '2026-12-21', callCount: 2, successCount: 1, cacheHitCount: 1, costEstimate: 0.1, promptTokens: 10, completionTokens: 5 }),
        fact({ date: '2026-12-21', callCount: 3, successCount: 3, cacheHitCount: 0, costEstimate: 0.2, promptTokens: 20, completionTokens: 10 }),
      ],
      ['2026-12-20', '2026-12-21'],
    );
    expect(trend).toEqual([
      { date: '2026-12-20', callCount: 0, successCount: 0, cacheHitCount: 0, costEstimate: 0, tokens: 0 },
      { date: '2026-12-21', callCount: 5, successCount: 4, cacheHitCount: 1, costEstimate: 0.3, tokens: 45 },
    ]);
  });

  it('groupFacts 输出精确字段、标签映射、1 位小数成本占比与稳定排序', () => {
    const featureRows = groupFacts(
      [
        fact({ feature: 'CONTRACT_PREFILL', costEstimate: 1, callCount: 2, successCount: 2, cacheHitCount: 1, promptTokens: 10, completionTokens: 20, latencySumMs: 300, helpfulCount: 1 }),
        fact({ feature: 'UNKNOWN_CODE', costEstimate: 2, callCount: 4, successCount: 2, cacheHitCount: 0, promptTokens: 5, completionTokens: 5, latencySumMs: 100, inaccurateCount: 2 }),
      ],
      'feature',
    );
    expect(featureRows).toEqual([
      { key: 'UNKNOWN_CODE', label: 'UNKNOWN_CODE', callCount: 4, successRate: 50, cacheHitRate: 0, tokens: 10, costEstimate: 2, costShare: 66.7, avgLatencyMs: 25, helpfulCount: 0, inaccurateCount: 2 },
      { key: 'CONTRACT_PREFILL', label: '合同预填', callCount: 2, successRate: 100, cacheHitRate: 50, tokens: 30, costEstimate: 1, costShare: 33.3, avgLatencyMs: 150, helpfulCount: 1, inaccurateCount: 0 },
    ]);

    const userRows = groupFacts(
      [
        fact({ userId: 'u1', costEstimate: 1, callCount: 1 }),
        fact({ userId: 'u2', costEstimate: 1, callCount: 2 }),
        fact({ userId: SYSTEM_USER_ID, costEstimate: 1, callCount: 1 }),
      ],
      'user',
      new Map([['u1', { name: '张三', employeeNo: 'E1' }]]),
    );
    expect(userRows.map((r) => r.key)).toEqual(['u2', SYSTEM_USER_ID, 'u1']);
    expect(userRows.map((r) => r.label)).toEqual(['u2', '系统', '张三']);
    expect(userRows[0]?.costShare).toBe(33.3);

    const modelRows = groupFacts([fact({ model: 'deepseek-ocr', costEstimate: 0, callCount: 2 })], 'model');
    expect(modelRows[0]).toMatchObject({ key: 'deepseek-ocr', label: 'deepseek-ocr', costShare: 0, successRate: 0 });
  });

  it('aiFeatureLabel 覆盖全部 6 个 AI_FEATURE code 并对未知 code 回退原值', () => {
    expect(aiFeatureLabel('CONTRACT_RISK_ANALYSIS')).toBe('合同风险分析（旧）');
    expect(aiFeatureLabel('BUSINESS_REPORT')).toBe('经营解读');
    expect(aiFeatureLabel('CONTRACT_OCR')).toBe('合同 OCR 识别');
    expect(aiFeatureLabel('CONTRACT_EXTRACT')).toBe('合同要素提取');
    expect(aiFeatureLabel('CONTRACT_PREFILL')).toBe('合同预填');
    expect(aiFeatureLabel('CONTRACT_REVIEW')).toBe('合同深度研判');
    expect(aiFeatureLabel('SOME_NEW_FEATURE')).toBe('SOME_NEW_FEATURE');
  });

  it('buildAiUsageWhere 新 model/userId 条件仅在非空时展开且 userIds 短路优先', () => {
    expect(buildAiUsageWhere({})).toEqual({});
    expect(buildAiUsageWhere({ model: 'M1', userId: 'u9' })).toEqual({
      model: 'M1',
      userId: { in: ['u9'] },
    });
    expect(buildAiUsageWhere({ model: 'M1', userId: 'u9', userIds: ['__no_match__'] })).toEqual({
      model: 'M1',
      userId: { in: ['__no_match__'] },
    });
    expect(buildAiUsageWhere({ cacheHit: false, userIds: ['u1', 'u2'] })).toEqual({
      cacheHit: false,
      userId: { in: ['u1', 'u2'] },
    });
  });
});

describe('fetchFactsForRange 零重复零遗漏合并', () => {
  it('已覆盖日只取日表（含其它 feature 覆盖的日期）、未覆盖日只取明细、今天永远取明细', async () => {
    const today = businessIsoDate(new Date());
    const d1 = shiftIso(today, -1);
    const d2 = shiftIso(today, -2);
    const d3 = shiftIso(today, -3);

    dbState.daily = [
      makeDaily({ date: d3, feature: 'F1', model: 'M1', userId: 'u1', callCount: 10, successCount: 8, cacheHitCount: 2, nonCacheCount: 8, nonCacheSuccessCount: 6, promptTokens: 100, completionTokens: 50, costEstimate: 1.25, latencySumMs: 5000 }),
      makeDaily({ date: d3, feature: 'F2', model: 'M1', userId: 'u1', callCount: 99, costEstimate: 99 }),
      // d1 只有其它 feature 的聚合行，但 d1 整天已被日表覆盖，绝不能再查明细补 F1。
      makeDaily({ date: d1, feature: 'F2', model: 'M1', userId: 'u1', callCount: 50, costEstimate: 9 }),
      // 即使日表误存了今天的行，今天也必须忽略日表只查明细。
      makeDaily({ date: today, feature: 'F1', model: 'M1', userId: 'u1', callCount: 777, costEstimate: 777 }),
    ];

    const atHour = (iso: string, hour: number) => new Date(dayStart(iso).getTime() + hour * 3_600_000);
    dbState.logs = [
      // d3 已覆盖日残留明细：不能计入。
      makeLog({ createdAt: atHour(d3, 10), feature: 'F1', costEstimate: 100 }),
      makeLog({ createdAt: atHour(d3, 11), feature: 'F1', costEstimate: 100 }),
      // d1 已覆盖日残留 F1 明细：虽然 F1 无日表行，也不能计入。
      makeLog({ createdAt: atHour(d1, 10), feature: 'F1', costEstimate: 100 }),
      makeLog({ createdAt: atHour(d1, 11), feature: 'F1', costEstimate: 100 }),
      // d2 未覆盖日：2 条 F1/M1/u1 明细计入，其它维度被过滤。
      makeLog({ createdAt: atHour(d2, 9), feature: 'F1', model: 'M1', userId: 'u1', status: 'SUCCESS', cacheHit: false, promptTokens: 10, completionTokens: 5, costEstimate: 0.1, latencyMs: 100, feedback: 'HELPFUL' }),
      makeLog({ createdAt: atHour(d2, 10), feature: 'F1', model: 'M1', userId: 'u1', status: 'FAILURE', cacheHit: false, promptTokens: 0, completionTokens: 0, costEstimate: null, latencyMs: 50, feedback: 'INACCURATE' }),
      makeLog({ createdAt: atHour(d2, 11), feature: 'F2', model: 'M1', userId: 'u1', costEstimate: 50 }),
      makeLog({ createdAt: atHour(d2, 12), feature: 'F1', model: 'OTHER_MODEL', userId: 'u1', costEstimate: 50 }),
      makeLog({ createdAt: atHour(d2, 13), feature: 'F1', model: 'M1', userId: 'u2', costEstimate: 50 }),
      // 今天：永远查明细，且受维度过滤。
      makeLog({ createdAt: atHour(today, 1), feature: 'F1', model: 'M1', userId: 'u1', status: 'SUCCESS', cacheHit: false, promptTokens: 20, completionTokens: 5, costEstimate: 0.2, latencyMs: 200 }),
    ];

    const rangeFrom = new Date(dayStart(d3).getTime() + 12 * 3_600_000);
    const result = await fetchFactsForRange(rangeFrom, endOfDay(today), {
      feature: 'F1',
      model: 'M1',
      userIds: ['u1'],
    });

    expect(result.allDates).toEqual([d3, d2, d1, today]);
    expect(mocks.dailyFindMany).toHaveBeenCalledTimes(2);
    const distinctCall = mocks.dailyFindMany.mock.calls[0]?.[0];
    expect(distinctCall?.where).toEqual({ date: { in: [d3, d2, d1] } });
    expect(distinctCall?.distinct).toEqual(['date']);
    expect(distinctCall?.select).toEqual({ date: true });

    const dailyRowsCall = mocks.dailyFindMany.mock.calls[1]?.[0];
    expect(dailyRowsCall?.where).toEqual({
      date: { in: [d3, d2, d1] },
      feature: 'F1',
      model: 'M1',
      userId: { in: ['u1'] },
    });

    const detailCalls = mocks.logFindMany.mock.calls
      .map(([args]) => args ?? {})
      .filter((args) => !args.select?.id);
    expect(detailCalls).toHaveLength(1);
    const detailWhere = detailCalls[0]?.where;
    const andList = detailWhere?.AND ? (Array.isArray(detailWhere.AND) ? detailWhere.AND : [detailWhere.AND]) : [];
    const orClause = andList.find((clause) => Array.isArray(clause.OR));
    const ranges = orClause?.OR ?? [];
    expect(ranges).toHaveLength(2);
    const detailDates = ranges.map((r) => {
      const range = r.createdAt as { gte: Date; lt: Date };
      expect(range.lt.getTime() - range.gte.getTime()).toBe(DAY_MS);
      return businessIsoDate(range.gte);
    });
    expect(detailDates).toEqual([d2, today]);
    expect(detailDates).not.toContain(d3);
    expect(detailDates).not.toContain(d1);

    expect(result.facts).toHaveLength(3);
    expect(summarizeFacts(result.facts)).toMatchObject({
      totalCalls: 13,
      failureCount: 3,
      costEstimate: 1.55,
      helpfulCount: 1,
      inaccurateCount: 1,
      promptTokens: 130,
      completionTokens: 60,
    });
    expect(result.partialDetailNote).toBeNull();
  });

  it('全量合并范围起点早于最早现存明细时返回 partialDetailNote', async () => {
    const today = businessIsoDate(new Date());
    const d2 = shiftIso(today, -2);
    const d1 = shiftIso(today, -1);
    dbState.daily = [makeDaily({ date: d2, feature: 'F1', callCount: 2 })];
    dbState.logs = [makeLog({ createdAt: new Date(dayStart(d1).getTime() + 3_600_000), feature: 'F1' })];
    const result = await fetchFactsForRange(dayStart(d2), endOfDay(d1), { feature: 'F1' });
    expect(result.facts.length).toBeGreaterThan(0);
    expect(result.partialDetailNote).toBe('部分早期调用明细已超出保留期清理，上方汇总与趋势包含完整历史聚合，下方明细仅展示现存记录');
    expect(result.partialDetailNote).not.toContain('未计入统计');
    expect(result.partialDetailNote).toContain('上方汇总与趋势包含完整历史聚合');
  });

  it('全量合并范围早于最早明细但无任何日聚合覆盖日期时不返回 partialDetailNote', async () => {
    const today = businessIsoDate(new Date());
    const d2 = shiftIso(today, -2);
    const d1 = shiftIso(today, -1);
    dbState.daily = [];
    dbState.logs = [makeLog({ createdAt: new Date(dayStart(d1).getTime() + 3_600_000), feature: 'F1' })];
    const result = await fetchFactsForRange(dayStart(d2), endOfDay(d1), { feature: 'F1' });
    expect(result.facts.length).toBeGreaterThan(0);
    expect(result.partialDetailNote).toBeNull();
  });

  it.each([
    ['status', { status: 'FAILURE' }],
    ['cacheHit', { cacheHit: false }],
    ['feedback', { feedback: 'INACCURATE' }],
  ] as const)('子集筛选 %s 不查日表、直接按明细精确过滤并返回 partialDetailNote', async (_label, subset) => {
    const today = businessIsoDate(new Date());
    const d1 = shiftIso(today, -1);
    dbState.daily = [makeDaily({ date: d1, feature: 'F1', callCount: 100, costEstimate: 100 })];
    dbState.logs = [
      makeLog({ createdAt: new Date(dayStart(d1).getTime() + 3_600_000), feature: 'F1', model: 'M1', userId: 'u1', status: 'FAILURE', cacheHit: false, costEstimate: null, feedback: 'INACCURATE', latencyMs: 120 }),
      makeLog({ createdAt: new Date(dayStart(d1).getTime() + 7_200_000), feature: 'F1', model: 'M1', userId: 'u1', status: 'SUCCESS', cacheHit: true, costEstimate: 0.5, feedback: 'HELPFUL', latencyMs: 30 }),
    ];
    const rangeFrom = dayStart(d1);
    const rangeTo = endOfDay(d1);
    const result = await fetchFactsForRange(rangeFrom, rangeTo, {
      feature: 'F1',
      model: 'M1',
      userIds: ['u1'],
      ...subset,
    });

    expect(mocks.dailyFindMany).not.toHaveBeenCalled();
    expect(mocks.logFindMany).toHaveBeenCalledTimes(1);
    const args = mocks.logFindMany.mock.calls[0]?.[0];
    expect(args?.take).toBe(200_000);
    expect(args?.where).toMatchObject({
      createdAt: { gte: rangeFrom, lte: rangeTo },
      feature: 'F1',
      model: 'M1',
      userId: { in: ['u1'] },
    });
    expect(summarizeFacts(result.facts).totalCalls).toBe(1);
    expect(result.partialDetailNote).toBe('按状态/缓存命中/反馈筛选时，汇总、趋势与分摊基于现存调用明细计算；超出明细保留期已清理的历史不纳入子集统计。');
  });
});

describe('getAiUsageDashboard 与 service 权限', () => {
  it('getAiUsageDashboard 无 AI_USAGE.READ 抛 403 且不查配置或数据库', async () => {
    await expect(getAiUsageDashboard(salesUser, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });
    expect(mocks.configEnsureFresh).not.toHaveBeenCalled();
    expect(mocks.dailyFindMany).not.toHaveBeenCalled();
  });

  it('getAiUsageDashboard 返回看板超集字段、分页明细附 task/feedbackAt、合并 summary 与不受筛选影响的 budget', async () => {
    const today = businessIsoDate(new Date());
    const d1 = shiftIso(today, -1);
    const now = new Date();
    const dayStartMs = dayStart(today).getTime();
    const t1 = new Date(Math.min(now.getTime(), dayStartMs + 60_000));
    const t2 = new Date(Math.min(now.getTime(), dayStartMs + 30_000));
    const feedbackAt = new Date('2026-12-01T08:00:00.000Z');

    dbState.daily = [
      makeDaily({ date: d1, feature: 'F1', model: 'M1', userId: 'u-human', callCount: 4, successCount: 4, cacheHitCount: 1, nonCacheCount: 3, nonCacheSuccessCount: 3, promptTokens: 40, completionTokens: 20, costEstimate: 2, latencySumMs: 4000 }),
    ];
    dbState.logs = [
      makeLog({ id: 'log-task', createdAt: t1, feature: 'F1', model: 'M1', userId: 'u-human', status: 'SUCCESS', cacheHit: false, promptTokens: 10, completionTokens: 5, costEstimate: 0.5, latencyMs: 1000, feedback: 'HELPFUL', feedbackAt }),
      makeLog({ id: 'log-sys', createdAt: t2, feature: 'F1', model: 'M1', userId: SYSTEM_USER_ID, status: 'SUCCESS', cacheHit: true, costEstimate: null, latencyMs: 0 }),
    ];
    dbState.tasks = [
      { id: 'task-1', usageLogId: 'log-task', status: 'SUCCEEDED', kind: 'CONTRACT_PREFILL', stage: 'DONE', entityType: 'Contract', entityId: 'contract-1' },
      { id: 'task-2', usageLogId: 'log-task', status: 'PENDING', kind: 'CONTRACT_PREFILL', stage: null, entityType: null, entityId: null },
    ];
    dbState.users = [{ id: 'u-human', name: '张三', employeeNo: 'E001' }];

    const result = await getAiUsageDashboard(adminUser, {
      page: 1,
      pageSize: 10,
      feature: 'F1',
      model: 'M1',
      userId: 'u-human',
      from: dayStart(d1),
      to: endOfDay(today),
    });

    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(10);
    expect(result.total).toBe(1);
    expect(result.summary.totalCalls).toBe(5);
    expect(result.summary.costEstimate).toBe(2.5);
    expect(result.list).toHaveLength(1);
    const row = result.list[0];
    expect(row?.id).toBe('log-task');
    expect(row?.feedbackAt).toBe(feedbackAt.toISOString());
    expect(typeof row?.createdAt).toBe('string');
    expect(row?.task).toEqual({
      id: 'task-1',
      status: 'SUCCEEDED',
      kind: 'CONTRACT_PREFILL',
      stage: 'DONE',
      entityType: 'Contract',
      entityId: 'contract-1',
    });
    expect(result.trend).toHaveLength(2);
    expect(result.trend[0]).toMatchObject({ date: d1, callCount: 4, tokens: 60, costEstimate: 2 });
    expect(result.trend[1]).toMatchObject({ date: today, callCount: 1, tokens: 15, costEstimate: 0.5 });
    expect(result.byFeature).toHaveLength(1);
    expect(result.byFeature[0]).toMatchObject({ key: 'F1', callCount: 5, costEstimate: 2.5 });
    expect(result.byModel[0]).toMatchObject({ key: 'M1', callCount: 5 });
    expect(result.byUser.map((u) => u.label)).toEqual(['张三']);
    expect(result.budget).toMatchObject({ monthlyBudgetUsd: 10, mode: 'WARN', warnPercent: 80 });
    expect(typeof result.budget.usedUsd).toBe('number');
    expect(result.partialDetailNote).toBe('部分早期调用明细已超出保留期清理，上方汇总与趋势包含完整历史聚合，下方明细仅展示现存记录');
    expect(result.partialDetailNote).not.toContain('未计入统计');
    expect(result.partialDetailNote).toContain('上方汇总与趋势包含完整历史聚合');
  });

  it('getAiUsageDashboard 系统行 task 为 null、byUser 系统标签、userKeyword 无命中双路短路、子集筛选同步 list', async () => {
    const today = businessIsoDate(new Date());
    const now = new Date();
    const t1 = new Date(Math.min(now.getTime(), dayStart(today).getTime() + 60_000));
    dbState.logs = [
      makeLog({ id: 'log-sys', createdAt: t1, feature: 'CONTRACT_PREFILL', model: 'M1', userId: SYSTEM_USER_ID, status: 'SUCCESS', costEstimate: 0.2 }),
      makeLog({ id: 'log-fail', createdAt: t1, feature: 'CONTRACT_PREFILL', model: 'M1', userId: SYSTEM_USER_ID, status: 'FAILURE', costEstimate: null }),
    ];

    const sysOnly = await getAiUsageDashboard(adminUser, {
      page: 1,
      pageSize: 10,
      feature: 'CONTRACT_PREFILL',
      status: 'FAILURE',
      from: startOfBusinessDay(now),
      to: endOfDay(today),
    });
    expect(sysOnly.list).toHaveLength(1);
    expect(sysOnly.list[0]?.id).toBe('log-fail');
    expect(sysOnly.list[0]?.task).toBeNull();
    expect(sysOnly.list[0]?.feedbackAt).toBeNull();
    expect(sysOnly.summary.totalCalls).toBe(1);
    expect(sysOnly.summary.failureCount).toBe(1);
    expect(sysOnly.byUser[0]).toMatchObject({ key: SYSTEM_USER_ID, label: '系统' });
    expect(sysOnly.partialDetailNote).not.toBeNull();

    const noMatch = await getAiUsageDashboard(adminUser, {
      page: 1,
      pageSize: 10,
      userKeyword: '绝对不存在的用户-xyz',
      from: startOfBusinessDay(now),
      to: endOfDay(today),
    });
    expect(noMatch.list).toEqual([]);
    expect(noMatch.total).toBe(0);
    expect(noMatch.summary.totalCalls).toBe(0);
    expect(noMatch.byFeature).toEqual([]);
  });

  it('getAiUsageDashboard 默认时间范围为本月 1 号到今天', async () => {
    const now = new Date();
    const p = businessDateParts(now);
    const result = await getAiUsageDashboard(adminUser, { page: 1, pageSize: 20, to: endOfDay(businessIsoDate(now)) });
    const expectedFirst = businessIsoDate(businessDayStart(p.year, p.month, 1));
    expect(result.trend[0]?.date).toBe(expectedFirst);
    expect(result.trend[result.trend.length - 1]?.date).toBe(businessIsoDate(now));
  });

  it('listAiUsageLogs 权限改为 AI_USAGE.READ，旧 OPERATION_LOG.READ 不再放行', async () => {
    try {
      setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
      await expect(listAiUsageLogs(salesUser, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });

      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
      const page = await listAiUsageLogs(salesUser, { page: 1, pageSize: 20 });
      expect(page).toMatchObject({ page: 1, pageSize: 20, total: 0, list: [] });
      expect(page.summary.totalCalls).toBe(0);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });

  it('exportAiUsageLogs 首行校验 AI_USAGE.EXPORT，拒绝仅有 READ 或 OPERATION_LOG.EXPORT', async () => {
    try {
      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
      await expect(exportAiUsageLogs(salesUser, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });

      setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.EXPORT] }]);
      await expect(exportAiUsageLogs(salesUser, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });
});
