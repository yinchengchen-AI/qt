import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiTask } from '@prisma/client';
import type { SessionUser } from '@/lib/types/session';
import { ApiError } from '@/server/http/api';
import { ERROR_CODES } from '@/lib/types/errors';

const cfg = vi.hoisted(() => ({ map: new Map<string, unknown>() }));
const db = vi.hoisted(() => ({
  monthSpent: '0',
  usageLogs: [] as Array<Record<string, unknown>>,
  createdTasks: [] as Array<Record<string, unknown>>,
  updateManyCalls: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
}));

vi.mock('@/server/services/system/config', () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((k: string) => cfg.map.get(k)),
}));
vi.mock('@/server/audit', () => ({ audit: vi.fn(async () => ({})) }));
vi.mock('@/server/db/prisma', () => ({
  prisma: {
    systemConfig: { findMany: vi.fn(async () => []) },
    operationLog: { findFirst: vi.fn(async () => null) },
    aiUsageLog: {
      aggregate: vi.fn(async () => ({ _sum: { costEstimate: db.monthSpent } })),
      count: vi.fn(async () => 0),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.usageLogs.push(args.data);
        return { id: `ulog-${db.usageLogs.length}` };
      }),
    },
    aiTask: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.createdTasks.push(args.data);
        return makeTask({ ...args.data, id: `task-${db.createdTasks.length}`, status: 'PENDING' });
      }),
      updateMany: vi.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        db.updateManyCalls.push(args);
        return { count: 1 };
      }),
    },
    user: {
      findFirst: vi.fn(async () => ({
        id: 'u1',
        employeeNo: 'S1',
        name: '测试销售',
        email: 's1@example.com',
        role: { code: 'SALES', permissions: [] },
      })),
    },
    role: { findUnique: vi.fn(async () => ({ permissions: [] })) },
    attachment: { findFirst: vi.fn(async () => ({ id: 'att-1', contractId: 'c-1', deletedAt: null })) },
    $queryRaw: vi.fn(async () => []),
  },
}));
vi.mock('@/server/storage/presign', () => ({
  getAttachmentForRead: vi.fn(async () => ({ id: 'att-1', deletedAt: null, contractId: 'c-1' })),
  canReadAttachment: vi.fn(async () => true),
}));
vi.mock('@/server/services/ai/contract-prefill', () => ({
  validatePrefillTarget: vi.fn(async () => ({ mode: 'CREATE', attachment: { id: 'att-1' }, contract: null })),
  computePrefillMeta: vi.fn(async () => ({ cacheScope: 'scope-1', inputFingerprint: 'fp-1', sha256: 'a'.repeat(64) })),
  runPrefillProposalWorkflow: vi.fn(async () => ({ result: { ok: true }, usageLogId: 'ulog-p' })),
}));
vi.mock('@/server/services/ai/contract-review', () => ({
  computeReviewFingerprintInfo: vi.fn(async () => ({ cacheScope: 'rs', inputFingerprint: 'rfp', sha256: 'b'.repeat(64) })),
  listReviewAttachments: vi.fn(async () => []),
  loadReviewTarget: vi.fn(async () => ({ id: 'c-1' })),
  runReviewWorkflow: vi.fn(async () => ({ result: { ok: true }, usageLogId: 'ulog-r', inputFingerprint: 'rfp' })),
  toReviewTaskView: vi.fn((t: unknown) => t),
}));
vi.mock('@/server/services/ai/task-runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/ai/task-runner')>();
  return { ...actual, kickAiWorker: vi.fn(() => {}) };
});

import { runClaimedAiTask } from '@/server/services/ai/task-runner';
import { enqueuePrefillTask, enqueueReviewTask } from '@/server/services/ai/orchestrator';
import { runPrefillProposalWorkflow } from '@/server/services/ai/contract-prefill';

const user: SessionUser = {
  id: 'u1',
  employeeNo: 'S1',
  name: '测试销售',
  email: 's1@example.com',
  roleCode: 'SALES',
  permissions: [],
};

function makeTask(overrides: Record<string, unknown> = {}): AiTask {
  const now = new Date();
  return {
    id: 'task-base',
    kind: 'CONTRACT_PREFILL',
    status: 'RUNNING',
    stage: 'RUNNING',
    dedupeKey: 'dk-1',
    inputFingerprint: 'fp-1',
    cacheScope: 'scope-1',
    requestedById: 'u1',
    entityType: 'Attachment',
    entityId: null,
    attachmentId: 'att-1',
    mode: 'CREATE',
    options: {},
    result: null,
    outcome: null,
    usageLogId: null,
    errorCode: null,
    errorMessage: null,
    attemptCount: 1,
    maxAttempts: 2,
    runAfter: now,
    leaseUntil: null,
    startedAt: now,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as AiTask;
}

beforeEach(() => {
  vi.clearAllMocks();
  cfg.map.clear();
  cfg.map.set('ai.enabled', true);
  cfg.map.set('ai.prefillEnabled', true);
  cfg.map.set('ai.reviewEnabled', true);
  cfg.map.set('ai.monthlyBudgetUsd', '100');
  cfg.map.set('ai.budgetMode', 'BLOCK');
  db.monthSpent = '0';
  db.usageLogs = [];
  db.createdTasks = [];
  db.updateManyCalls = [];
  vi.stubEnv('DEEPSEEK_API_KEY', 'test-key');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('orchestrator 月预算入队与执行预检（recordUsageLog: false）', () => {
  it('月预算 BLOCK 超限时预填入队与研判入队均提前 403 拦截且不写任务或用量日志', async () => {
    db.monthSpent = '150';
    await expect(enqueuePrefillTask(user, { attachmentId: 'att-1', mode: 'CREATE' })).rejects.toMatchObject({
      errorCode: 'AI_BUDGET_EXCEEDED',
      status: 403,
    });
    await expect(enqueueReviewTask(user, 'c-1', { attachmentId: 'att-1' })).rejects.toMatchObject({
      errorCode: 'AI_BUDGET_EXCEEDED',
      status: 403,
    });
    expect(db.createdTasks).toHaveLength(0);
    expect(db.usageLogs).toHaveLength(0);
  });

  it('预算未超限时预填与研判正常入队', async () => {
    db.monthSpent = '50';
    await expect(enqueuePrefillTask(user, { attachmentId: 'att-1', mode: 'CREATE' })).resolves.toMatchObject({
      status: 'PENDING',
      reused: false,
    });
    await expect(enqueueReviewTask(user, 'c-1', { attachmentId: 'att-1' })).resolves.toMatchObject({
      status: 'PENDING',
      reused: false,
    });
    expect(db.createdTasks).toHaveLength(2);
    expect(db.usageLogs).toHaveLength(0);
  });

  it('executeScenarioTask 在预填工作流前预检预算且预检不落 AiUsageLog', async () => {
    db.monthSpent = '150';
    const status = await runClaimedAiTask(makeTask({ kind: 'CONTRACT_PREFILL' }));
    expect(status).toBe('FAILED');
    expect(db.updateManyCalls[0]?.data).toMatchObject({
      status: 'FAILED',
      errorCode: 'AI_BUDGET_EXCEEDED',
    });
    expect(runPrefillProposalWorkflow).not.toHaveBeenCalled();
    expect(db.usageLogs).toHaveLength(0);
  });
});

describe('task-runner 预算错误不可重试', () => {
  it('AiCallError 业务码 BUDGET_EXCEEDED 即使 retryable 标记为 true 也直接 FAILED 不重试', async () => {
    const err = Object.assign(new Error('本月预算已达上限'), { aiCode: 'BUDGET_EXCEEDED', retryable: true });
    const status = await runClaimedAiTask(makeTask({ attemptCount: 1, maxAttempts: 3 }), async () => { throw err; });
    expect(status).toBe('FAILED');
    expect(db.updateManyCalls).toHaveLength(1);
    expect(db.updateManyCalls[0]?.data).toMatchObject({
      status: 'FAILED',
      errorCode: 'BUDGET_EXCEEDED',
      errorMessage: '本月预算已达上限',
    });
  });

  it('ApiError AI_BUDGET_EXCEEDED 即使 retryable 标记为 true 也直接 FAILED 不重试', async () => {
    const err = Object.assign(new ApiError(ERROR_CODES.AI_BUDGET_EXCEEDED, '预算已用尽', 403), { retryable: true });
    const status = await runClaimedAiTask(makeTask({ attemptCount: 1, maxAttempts: 3 }), async () => { throw err; });
    expect(status).toBe('FAILED');
    expect(db.updateManyCalls[0]?.data).toMatchObject({
      status: 'FAILED',
      errorCode: 'AI_BUDGET_EXCEEDED',
    });
  });
});
