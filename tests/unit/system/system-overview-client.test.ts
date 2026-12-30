import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Drawer, Popconfirm, Select, Table, Tabs } from 'antd';
import { SystemOverviewClient } from '@/app/(app)/admin/system/_components/SystemOverviewClient';
import {
  HookHarness,
  findButtonByText,
  findByType,
} from '@/tests/helpers/hook-harness';

const sessionState = vi.hoisted(() => ({
  permissions: [] as Array<{ resource: string; actions: string[] }>,
}));

const navState = vi.hoisted(() => ({
  search: '',
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'test-user-1',
        employeeNo: 'T001',
        name: '系统管理员',
        roleCode: 'ADMIN',
        permissions: sessionState.permissions,
      },
    },
    status: 'authenticated',
  }),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navState.search),
  useRouter: () => ({ replace: vi.fn() }),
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

function makeMessageMock(): MessageMock {
  return { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as unknown as Response;
}

type DeferredResponse = {
  promise: Promise<Response>;
  resolve: (r: Response) => void;
};

function makeJob(overrides: Record<string, unknown> = {}) {
  return {
    code: 'task-a',
    name: '任务A',
    description: '任务 A 说明',
    scheduleText: '每天 02:00',
    minIntervalHours: 1,
    timeoutMs: 60_000,
    manualEnabled: true,
    running: false,
    lastRun: null,
    nextEligibleAt: null,
    ...overrides,
  };
}

const HEALTH = {
  checkedAt: '2026-12-29T08:00:00.000Z',
  alerts: [],
  app: {
    ok: true,
    version: 'v0.29.0',
    startedAt: '2026-12-29T00:00:00.000Z',
    uptimeSeconds: 3600,
    nodeVersion: 'v20.19.0',
    memoryRssMb: 256,
  },
  database: { ok: true, latencyMs: 5, sizeBytes: 1024 * 1024 },
  minio: { configured: true, ok: true, latencyMs: 8 },
  disk: { ok: true, freeBytes: 1024, totalBytes: 2048, freePercent: 50 },
  backup: {
    ok: true,
    lastSuccessAt: '2026-12-29T01:00:00.000Z',
    lastBackupOk: true,
    fileName: 'backup.sql.gz',
    sizeBytes: 2048,
    minioMirrored: true,
  },
  cronHeartbeat: { ok: true, lastStartedAt: '2026-12-29T07:55:00.000Z' },
};

type JobFixture = ReturnType<typeof makeJob>;
type ButtonElementLike = { props: Record<string, unknown> };

describe('SystemOverviewClient 交互与并发安全', () => {
  let messageMock: MessageMock;
  let fetchMock: ReturnType<typeof vi.fn>;
  let baseFetchImpl: (url: unknown, init?: unknown) => Promise<Response>;
  let runImpl: ((jobName: string) => Promise<Response>) | undefined;
  const harnesses: Array<HookHarness<Record<string, never>>> = [];
  const openDeferreds = new Set<DeferredResponse>();

  function deferredResponse(): DeferredResponse {
    let resolveFn!: (r: Response) => void;
    const promise = new Promise<Response>((res) => {
      resolveFn = res;
    });
    const d: DeferredResponse = {
      promise,
      resolve: (r: Response) => {
        openDeferreds.delete(d);
        resolveFn(r);
      },
    };
    openDeferreds.add(d);
    return d;
  }

  function trackHarness() {
    const h = new HookHarness<Record<string, never>>(
      () => SystemOverviewClient(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(h);
    return h;
  }

  function jobsFixture() {
    return [
      makeJob({ code: 'task-a', name: '任务A' }),
      makeJob({ code: 'task-b', name: '任务B' }),
      makeJob({ code: 'contract-expiring', name: '合同到期提醒' }),
    ];
  }

  function runSuccessData(status = 'SUCCESS', errorMessage: string | null = null) {
    return {
      kind: 'single',
      skipped: false,
      reason: null,
      nextRunAt: null,
      jobRun: { status, errorMessage },
    };
  }

  function runPostCalls() {
    return fetchMock.mock.calls.filter(
      ([u, init]) =>
        String(u) === '/api/system/jobs/run' &&
        String((init as RequestInit | undefined)?.method ?? 'GET') === 'POST',
    );
  }

  function jobsChildren(tree: unknown): unknown {
    const tabsEl = findByType(tree, Tabs)[0];
    expect(tabsEl).toBeDefined();
    const items = (tabsEl!.props.items ?? []) as Array<{
      key: string;
      children?: ReactNode;
    }>;
    const item = items.find((i) => i.key === 'jobs');
    expect(item).toBeDefined();
    return item!.children;
  }

  function runsChildren(tree: unknown): unknown {
    const tabsEl = findByType(tree, Tabs)[0];
    const items = (tabsEl?.props.items ?? []) as Array<{
      key: string;
      children?: ReactNode;
    }>;
    const item = items.find((i) => i.key === 'runs');
    expect(item).toBeDefined();
    return item!.children;
  }

  function getRowButtons(tree: unknown, row: JobFixture) {
    const tables = findByType(jobsChildren(tree), Table).filter(
      (t) => t.props.rowKey === 'code',
    );
    expect(tables).toHaveLength(1);
    const cols = (tables[0]!.props.columns ?? []) as Array<{
      title?: ReactNode;
      render?: (value: unknown, record: JobFixture, index: number) => ReactNode;
    }>;
    const actionCol = cols.find((c) => c.title === '操作');
    expect(actionCol?.render).toBeDefined();
    const cellNode = actionCol!.render!(null, row, 0);
    const runBtns = findButtonByText(cellNode, '立即执行');
    const historyBtns = findButtonByText(cellNode, '历史');
    expect(runBtns).toHaveLength(1);
    expect(historyBtns).toHaveLength(1);
    return {
      runBtn: runBtns[0] as unknown as ButtonElementLike,
      historyBtn: historyBtns[0] as unknown as ButtonElementLike,
    };
  }

  function getRunAllControls(tree: unknown) {
    const jc = jobsChildren(tree);
    const runAllBtns = findButtonByText(jc, '执行全部到期任务');
    const popconfirm = findByType(jc, Popconfirm).find(
      (p) =>
        findButtonByText(p.props.children, '执行全部到期任务').length === 1,
    );
    expect(runAllBtns).toHaveLength(1);
    expect(popconfirm).toBeDefined();
    return {
      runAllBtn: runAllBtns[0] as unknown as ButtonElementLike,
      onConfirm: popconfirm!.props.onConfirm as () => unknown,
    };
  }

  function getDrawerTable(tree: unknown) {
    const drawers = findByType(tree, Drawer);
    expect(drawers).toHaveLength(1);
    const drawer = drawers[0]!;
    const tables = findByType(drawer.props.children, Table);
    expect(tables).toHaveLength(1);
    return {
      drawer,
      table: tables[0]!,
    };
  }

  function makeRunRow(id: string, jobName: string) {
    return {
      id,
      jobName,
      status: 'SUCCESS',
      triggerType: 'MANUAL',
      triggeredById: 'u-1',
      triggeredByName: '系统管理员',
      startedAt: '2026-12-29T07:00:00.000Z',
      finishedAt: '2026-12-29T07:00:01.000Z',
      durationMs: 1000,
      scanned: 1,
      created: 0,
      updated: 1,
      errorMessage: null,
      summary: { ok: true },
    };
  }

  beforeEach(() => {
    sessionState.permissions = [{ resource: 'SYSTEM_OPS', actions: ['READ', 'UPDATE'] }];
    navState.search = '';
    messageMock = makeMessageMock();
    runImpl = undefined;
    fetchMock = vi.fn(async (urlInput: unknown, init?: unknown) => {
      const url = String(urlInput);
      const reqInit = (init ?? {}) as RequestInit;
      if (url === '/api/system/health') {
        return jsonResponse({ code: 0, data: HEALTH });
      }
      if (url === '/api/system/jobs') {
        return jsonResponse({ code: 0, data: jobsFixture() });
      }
      const parsed = new URL(url, 'http://localhost');
      if (parsed.pathname === '/api/system/job-runs') {
        return jsonResponse({
          code: 0,
          data: { list: [], total: 0, page: 1, pageSize: 20 },
        });
      }
      if (parsed.pathname === '/api/system/jobs/run' && reqInit.method === 'POST') {
        const body = JSON.parse(String(reqInit.body ?? '{}')) as { jobName?: string };
        if (runImpl) return runImpl(body.jobName ?? '');
        return jsonResponse({ code: 0, data: runSuccessData() });
      }
      if (parsed.pathname === '/api/admin/ai-usage/budget') {
        return jsonResponse({
          code: 0,
          data: {
            monthlyBudgetUsd: null,
            usedUsd: 0,
            percent: null,
            mode: 'WARN',
            warnPercent: 80,
          },
        });
      }
      throw new Error(`unexpected fetch url: ${url}`);
    });
    baseFetchImpl = fetchMock.getMockImplementation() as (
      url: unknown,
      init?: unknown,
    ) => Promise<Response>;
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    for (const d of Array.from(openDeferreds)) {
      d.resolve(
        jsonResponse({
          code: 0,
          data: {
            kind: 'all',
            results: [],
            list: [],
            total: 0,
            page: 1,
            pageSize: 50,
          },
        }),
      );
    }
    openDeferreds.clear();
    for (const h of harnesses) h.unmount();
    harnesses.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('单飞互斥与跨按钮拦截：任务 A 运行期间所有行与全部执行禁用，忽略 B 与批量触发，结束后释放锁', async () => {
    const deferreds = new Map<string, DeferredResponse>();
    runImpl = (jobName: string) => {
      const existing = deferreds.get(jobName);
      if (existing) return existing.promise;
      const d = deferredResponse();
      deferreds.set(jobName, d);
      return d.promise;
    };

    const harness = trackHarness();
    await harness.flush();
    const rowA = makeJob({ code: 'task-a', name: '任务A' });
    const rowB = makeJob({ code: 'task-b', name: '任务B' });
    const rowC = makeJob({ code: 'contract-expiring', name: '合同到期提醒' });

    (getRowButtons(harness.tree, rowA).runBtn.props.onClick as () => void)();
    await harness.flush();

    expect(runPostCalls()).toHaveLength(1);
    expect(
      JSON.parse(String((runPostCalls()[0]![1] as RequestInit).body)),
    ).toEqual({ jobName: 'task-a' });
    expect(getRowButtons(harness.tree, rowA).runBtn.props.disabled).toBe(true);
    expect(getRowButtons(harness.tree, rowA).runBtn.props.loading).toBe(true);
    expect(getRowButtons(harness.tree, rowB).runBtn.props.disabled).toBe(true);
    expect(getRowButtons(harness.tree, rowC).runBtn.props.disabled).toBe(true);
    const duringAll = getRunAllControls(harness.tree);
    expect(duringAll.runAllBtn.props.disabled).toBe(true);

    (getRowButtons(harness.tree, rowB).runBtn.props.onClick as () => void)();
    void duringAll.onConfirm();
    await harness.flush();

    expect(runPostCalls()).toHaveLength(1);
    expect(deferreds.has('task-b')).toBe(false);
    expect(deferreds.has('all')).toBe(false);

    deferreds.get('task-a')!.resolve(
      jsonResponse({ code: 0, data: runSuccessData('SUCCESS') }),
    );
    await harness.flush();

    const afterAButtons = getRowButtons(harness.tree, rowA).runBtn;
    expect(afterAButtons.props.loading).toBe(false);
    expect(afterAButtons.props.disabled).toBe(false);
    expect(messageMock.success).toHaveBeenCalledWith(
      expect.stringContaining('执行成功'),
    );

    (getRowButtons(harness.tree, rowB).runBtn.props.onClick as () => void)();
    expect(runPostCalls()).toHaveLength(2);
    expect(
      JSON.parse(String((runPostCalls()[1]![1] as RequestInit).body)),
    ).toEqual({ jobName: 'task-b' });

    deferreds.get('task-b')!.resolve(
      jsonResponse({ code: 0, data: runSuccessData('SUCCESS') }),
    );
    await harness.flush();
    harness.unmount();
  });

  it('同帧极快双击拦截：未 flush 连续同步点击两次只发出一次 POST', async () => {
    const d = deferredResponse();
    runImpl = () => d.promise;

    const harness = trackHarness();
    await harness.flush();
    const rowA = makeJob({ code: 'task-a', name: '任务A' });
    const btn = getRowButtons(harness.tree, rowA).runBtn;
    const onClick = btn.props.onClick as () => void;

    onClick();
    onClick();

    expect(runPostCalls()).toHaveLength(1);
    expect(
      JSON.parse(String((runPostCalls()[0]![1] as RequestInit).body)),
    ).toEqual({ jobName: 'task-a' });

    d.resolve(jsonResponse({ code: 0, data: runSuccessData('SUCCESS') }));
    await harness.flush();
    expect(getRowButtons(harness.tree, rowA).runBtn.props.disabled).toBe(false);
    harness.unmount();
  });

  it('PARTIAL 带英文 errorMessage 时 warning 文案包含「部分完成」', async () => {
    runImpl = () =>
      Promise.resolve(
        jsonResponse({
          code: 0,
          data: runSuccessData('PARTIAL', 'fetch failed'),
        }),
      );

    const harness = trackHarness();
    await harness.flush();
    const rowA = makeJob({ code: 'task-a', name: '任务A' });
    (getRowButtons(harness.tree, rowA).runBtn.props.onClick as () => void)();
    await harness.flush();

    expect(messageMock.warning).toHaveBeenCalledTimes(1);
    expect(messageMock.warning).toHaveBeenCalledWith(
      expect.stringContaining('部分完成'),
    );
    expect(String(messageMock.warning.mock.calls[0]![0])).toContain('fetch failed');
    expect(messageMock.success).not.toHaveBeenCalled();
    harness.unmount();
  });

  it('FAILED 带英文 errorMessage 或空 jobRun 时 error 文案包含「失败」', async () => {
    runImpl = () =>
      Promise.resolve(
        jsonResponse({
          code: 0,
          data: runSuccessData('FAILED', 'connect ECONNREFUSED'),
        }),
      );

    const harness = trackHarness();
    await harness.flush();
    const rowA = makeJob({ code: 'task-a', name: '任务A' });
    (getRowButtons(harness.tree, rowA).runBtn.props.onClick as () => void)();
    await harness.flush();

    expect(messageMock.error).toHaveBeenCalledTimes(1);
    expect(messageMock.error).toHaveBeenCalledWith(
      expect.stringContaining('失败'),
    );
    expect(String(messageMock.error.mock.calls[0]![0])).toContain(
      'connect ECONNREFUSED',
    );

    messageMock.error.mockClear();
    runImpl = () =>
      Promise.resolve(
        jsonResponse({
          code: 0,
          data: {
            kind: 'single',
            skipped: false,
            reason: null,
            nextRunAt: null,
            jobRun: null,
          },
        }),
      );
    (getRowButtons(harness.tree, rowA).runBtn.props.onClick as () => void)();
    await harness.flush();

    expect(messageMock.error).toHaveBeenCalledTimes(1);
    expect(messageMock.error).toHaveBeenCalledWith(
      expect.stringContaining('失败'),
    );
    harness.unmount();
  });

  it('历史 Drawer 乱序响应只认最新：先开 A 再开 B，B 先返回后 A 返回不覆盖 B 的数据与状态', async () => {
    const histA = deferredResponse();
    const histB = deferredResponse();
    fetchMock.mockImplementation(async (urlInput: unknown, init?: unknown) => {
      const parsed = new URL(String(urlInput), 'http://localhost');
      if (parsed.pathname === '/api/system/job-runs') {
        const jobName = parsed.searchParams.get('jobName');
        if (jobName === 'task-a') return histA.promise;
        if (jobName === 'task-b') return histB.promise;
      }
      return baseFetchImpl(urlInput, init);
    });

    const harness = trackHarness();
    await harness.flush();
    const rowA = makeJob({ code: 'task-a', name: '任务A' });
    const rowB = makeJob({ code: 'task-b', name: '任务B' });

    (getRowButtons(harness.tree, rowA).historyBtn.props.onClick as () => void)();
    await harness.flush();
    const afterA = getDrawerTable(harness.tree);
    expect(afterA.drawer.props.open).toBe(true);
    expect(afterA.table.props.loading).toBe(true);

    (getRowButtons(harness.tree, rowB).historyBtn.props.onClick as () => void)();
    await harness.flush();
    const afterBOpen = getDrawerTable(harness.tree);
    expect(afterBOpen.drawer.props.open).toBe(true);
    expect(afterBOpen.drawer.props.title).toBe('task-b - 执行历史');
    expect(afterBOpen.table.props.loading).toBe(true);

    histB.resolve(
      jsonResponse({
        code: 0,
        data: {
          list: [makeRunRow('run-b', 'task-b')],
          total: 1,
          page: 1,
          pageSize: 50,
        },
      }),
    );
    await harness.flush();
    const afterBResolved = getDrawerTable(harness.tree);
    expect(
      (afterBResolved.table.props.dataSource as Array<{ id: string }>).map(
        (r) => r.id,
      ),
    ).toEqual(['run-b']);
    expect(afterBResolved.table.props.loading).toBe(false);

    histA.resolve(
      jsonResponse({
        code: 0,
        data: {
          list: [makeRunRow('run-a', 'task-a')],
          total: 1,
          page: 1,
          pageSize: 50,
        },
      }),
    );
    await harness.flush();
    const afterAResolved = getDrawerTable(harness.tree);
    const ids = (afterAResolved.table.props.dataSource as Array<{ id: string }>).map(
      (r) => r.id,
    );
    expect(ids).toEqual(['run-b']);
    expect(ids).not.toContain('run-a');
    expect(afterAResolved.drawer.props.open).toBe(true);
    expect(afterAResolved.drawer.props.title).toBe('task-b - 执行历史');
    expect(afterAResolved.table.props.loading).toBe(false);

    (afterAResolved.drawer.props.onClose as () => void)();
    await harness.flush();
    expect(getDrawerTable(harness.tree).drawer.props.open).toBe(false);
    harness.unmount();
  });

  it('运行记录 loadRuns 乱序响应丢弃过期结果并保留最新 loading 状态', async () => {
    const slow = deferredResponse();
    const fast = deferredResponse();
    navState.search = 'tab=runs';
    let filterPhase = false;

    fetchMock.mockImplementation(async (urlInput: unknown, init?: unknown) => {
      const parsed = new URL(String(urlInput), 'http://localhost');
      if (parsed.pathname === '/api/system/job-runs' && filterPhase) {
        const status = parsed.searchParams.get('status');
        if (status === 'FAILED') return slow.promise;
        if (status === 'SUCCESS') return fast.promise;
      }
      return baseFetchImpl(urlInput, init);
    });

    const harness = trackHarness();
    await harness.flush();
    expect(findByType(harness.tree, Tabs)[0]!.props.activeKey).toBe('runs');

    filterPhase = true;
    const selects = findByType(runsChildren(harness.tree), Select);
    expect(selects.length).toBeGreaterThanOrEqual(3);
    const statusSelect = selects[1]!;

    (statusSelect.props.onChange as (v: string) => void)('FAILED');
    await harness.flush();
    (findButtonByText(runsChildren(harness.tree), '查询')[0]!.props.onClick as () => void)();
    await harness.flush();

    (statusSelect.props.onChange as (v: string) => void)('SUCCESS');
    await harness.flush();
    (findButtonByText(runsChildren(harness.tree), '查询')[0]!.props.onClick as () => void)();
    await harness.flush();

    fast.resolve(
      jsonResponse({
        code: 0,
        data: {
          list: [makeRunRow('run-fast', 'task-b')],
          total: 1,
          page: 1,
          pageSize: 20,
        },
      }),
    );
    await harness.flush();

    slow.resolve(
      jsonResponse({
        code: 0,
        data: {
          list: [makeRunRow('run-slow', 'task-a')],
          total: 1,
          page: 1,
          pageSize: 20,
        },
      }),
    );
    await harness.flush();

    const runsTables = findByType(runsChildren(harness.tree), Table).filter(
      (t) => t.props.rowKey === 'id',
    );
    expect(runsTables).toHaveLength(1);
    const ids = (runsTables[0]!.props.dataSource as Array<{ id: string }>).map(
      (r) => r.id,
    );
    expect(ids).toEqual(['run-fast']);
    expect(ids).not.toContain('run-slow');
    expect(runsTables[0]!.props.loading).toBe(false);
    harness.unmount();
  });

  it('权限分支：无 SYSTEM_OPS.UPDATE 行按钮禁用且不渲染批量按钮；无 AI_USAGE.READ 不请求预算接口', async () => {
    sessionState.permissions = [{ resource: 'SYSTEM_OPS', actions: ['READ'] }];
    const harness = trackHarness();
    await harness.flush();

    const rowA = makeJob({ code: 'task-a', name: '任务A' });
    const rowB = makeJob({ code: 'task-b', name: '任务B' });
    expect(getRowButtons(harness.tree, rowA).runBtn.props.disabled).toBe(true);
    expect(getRowButtons(harness.tree, rowB).runBtn.props.disabled).toBe(true);
    expect(
      findButtonByText(jobsChildren(harness.tree), '执行全部到期任务'),
    ).toHaveLength(0);
    expect(
      fetchMock.mock.calls.some(([u]) =>
        String(u).includes('/api/admin/ai-usage/budget'),
      ),
    ).toBe(false);
    harness.unmount();
  });
});
