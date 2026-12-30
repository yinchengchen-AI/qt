import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Progress, Table } from 'antd';
import { AiUsageOverviewTab } from '@/app/(app)/admin/ai-usage/_components/AiUsageOverviewTab';
import { HookHarness, findByType } from '@/tests/helpers/hook-harness';

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'admin-1',
        employeeNo: 'admin',
        name: '系统管理员',
        roleCode: 'ADMIN',
        permissions: [{ resource: 'AI_USAGE', actions: ['READ', 'EXPORT'] }],
      },
    },
    status: 'authenticated',
  }),
}));

type MessageMock = {
  success: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  warning: ReturnType<typeof vi.fn>;
  info: ReturnType<typeof vi.fn>;
};

function makeContexts(messageMock: MessageMock) {
  return new Map<unknown, unknown>([
    [
      'app-context',
      {
        message: messageMock,
        modal: { confirm: vi.fn() },
        notification: {},
      },
    ],
  ]);
}

function makeDashboardData() {
  const breakdownItem = {
    key: 'CONTRACT_PREFILL',
    label: '合同预填',
    callCount: 10,
    successRate: 100,
    cacheHitRate: 20,
    tokens: 1200,
    costEstimate: 0.25,
    costShare: 40,
    avgLatencyMs: 320,
    helpfulCount: 3,
    inaccurateCount: 1,
  };
  return {
    list: [
      {
        id: 'log-1',
        feature: 'CONTRACT_PREFILL',
        userId: 'u1',
        userName: '张三',
        userEmployeeNo: 'E001',
        model: 'deepseek-flash',
        requestedModel: 'deepseek-flash',
        cacheHit: false,
        promptTokens: 100,
        completionTokens: 20,
        promptCacheHitTokens: 0,
        reasoningTokens: 5,
        billedPages: 0,
        feedback: 'HELPFUL',
        feedbackAt: '2026-12-29T03:00:00.000Z',
        costEstimate: 0.001,
        latencyMs: 300,
        status: 'SUCCESS',
        errorMessage: null,
        requestId: 'req-1',
        createdAt: '2026-12-29T02:00:00.000Z',
        task: null,
      },
    ],
    total: 1,
    page: 1,
    pageSize: 20,
    summary: {
      totalCalls: 10,
      cacheHitCount: 2,
      cacheHitRate: 20,
      failureCount: 0,
      promptTokens: 1000,
      completionTokens: 200,
      costEstimate: 0.25,
      avgLatencyMs: 320,
      billedPages: 0,
      promptCacheHitTokens: 200,
      nonCacheSuccessRate: 100,
      helpfulCount: 3,
      inaccurateCount: 1,
    },
    trend: [
      {
        date: '2026-12-29',
        callCount: 10,
        successCount: 10,
        cacheHitCount: 2,
        costEstimate: 0.25,
        tokens: 1200,
      },
    ],
    byFeature: [breakdownItem],
    byUser: [],
    byModel: [],
    budget: {
      monthlyBudgetUsd: 10,
      usedUsd: 0.25,
      percent: 2.5,
      mode: 'WARN',
      warnPercent: 80,
      blockedCountThisMonth: 0,
    },
    partialDetailNote: null,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as unknown as Response;
}

describe('AiUsageOverviewTab 占比进度条', () => {
  let harnesses: Array<HookHarness<Record<string, never>>>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    harnesses = [];
    fetchMock = vi.fn(async () =>
      jsonResponse({ code: 0, message: 'ok', data: makeDashboardData() }),
    );
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    for (const harness of harnesses.splice(0)) harness.unmount();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('占比列 Progress 不传废弃 strokeWidth，SSR 无 deprecated 告警且高度 4px、宽度 100%', async () => {
    const messageMock: MessageMock = {
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
    };
    const harness = new HookHarness<Record<string, never>>(
      () => AiUsageOverviewTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const tables = findByType(harness.tree, Table).filter((t) => t.props.rowKey === 'key');
    expect(tables).toHaveLength(1);
    const columns = (tables[0]!.props.columns ?? []) as Array<{
      dataIndex?: string;
      render?: (value: unknown, record: ReturnType<typeof makeDashboardData>['byFeature'][number], index: number) => ReactNode;
    }>;
    const shareColumn = columns.find((c) => c.dataIndex === 'costShare' && c.render);
    expect(shareColumn).toBeDefined();

    const record = makeDashboardData().byFeature[0]!;
    const cellNode = shareColumn!.render!(record.costShare, record, 0);
    const progressElements = findByType(cellNode, Progress);
    expect(progressElements).toHaveLength(1);
    const progressElement = progressElements[0]!;

    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const html = renderToStaticMarkup(progressElement);
      const deprecatedCalls = spy.mock.calls.filter((call) =>
        call.some((arg) => typeof arg === 'string' && arg.includes('deprecated')),
      );
      expect(deprecatedCalls).toEqual([]);
      expect(progressElement.props).not.toHaveProperty('strokeWidth');
      expect(html).toMatch(/height:\s*4px/);
      expect(html).toMatch(/width:\s*100%/);
      expect(html).not.toMatch(/width:\s*4px/);
    } finally {
      spy.mockRestore();
    }
  });
});
