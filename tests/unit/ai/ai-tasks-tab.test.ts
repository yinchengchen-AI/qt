import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, Card, Drawer, Input, Popconfirm, Select, Table } from 'antd';
import { AiTasksTab } from '@/app/(app)/admin/ai-usage/_components/AiTasksTab';
import { GET as listGET } from '@/app/api/admin/ai-tasks/route';
import { HookHarness, findByType, findElements } from '@/tests/helpers/hook-harness';

const mocks = vi.hoisted(() => ({
  sessionState: {
    permissions: [{ resource: 'AI_USAGE', actions: ['READ', 'UPDATE'] }] as Array<{
      resource: string;
      actions: string[];
    }>,
  },
  listAdminAiTasks: vi.fn(),
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'user-1',
        employeeNo: 'E001',
        name: '管理员',
        roleCode: 'ADMIN',
        permissions: mocks.sessionState.permissions,
      },
    },
    status: 'authenticated',
  }),
}));

vi.mock('@/server/auth/session', () => ({
  requireSession: vi.fn(async () => ({
    id: 'user-1',
    employeeNo: 'E001',
    name: '管理员',
    email: 'admin@example.com',
    roleCode: 'ADMIN',
    permissions: mocks.sessionState.permissions,
  })),
}));

vi.mock('@/server/services/ai/admin-tasks', () => ({
  listAdminAiTasks: mocks.listAdminAiTasks,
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

function makeRow(id: string, status: string) {
  return {
    id,
    kind: 'CONTRACT_PREFILL',
    status,
    stage: null,
    requestedById: 'user-1',
    entityType: 'Contract',
    entityId: 'contract-1',
    attachmentId: null,
    mode: null,
    attemptCount: status === 'FAILED' ? 3 : 1,
    maxAttempts: 3,
    runAfter: '2026-12-29T02:00:00.000Z',
    leaseUntil: null,
    startedAt: '2026-12-29T01:00:00.000Z',
    finishedAt: status === 'FAILED' ? '2026-12-29T01:00:05.000Z' : null,
    errorCode: status === 'FAILED' ? 'AI_TIMEOUT' : null,
    errorMessage: status === 'FAILED' ? '上游超时' : null,
    usageLogId: null,
    createdAt: '2026-12-29T01:00:00.000Z',
    updatedAt: '2026-12-29T01:00:05.000Z',
    userName: '张三',
    userEmployeeNo: 'E001',
    contractNo: 'HT-2026-001',
    contractId: 'contract-1',
    contractTitle: '测试合同',
    durationMs: status === 'FAILED' ? 5000 : null,
    isStalled: false,
  };
}

const COUNTS = {
  pendingNow: 3,
  pendingRetry: 2,
  running: 1,
  stalled: 0,
  failedToday: 4,
  succeededToday: 9,
};

const ISO_Z_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function getCardByTitle(tree: unknown, title: string) {
  const cards = findByType(tree, Card).filter((c) => c.props.title === title);
  expect(cards).toHaveLength(1);
  return cards[0]!;
}

function lastGetUrl(fetchMock: ReturnType<typeof vi.fn>): URL {
  const getCalls = fetchMock.mock.calls.filter(
    ([input, init]) =>
      String(input).startsWith('/api/admin/ai-tasks?') &&
      (!init || !init.method || init.method === 'GET'),
  );
  expect(getCalls.length).toBeGreaterThan(0);
  const [last] = getCalls.slice(-1);
  return new URL(`http://localhost${String(last![0])}`);
}

function renderActionCell(tree: unknown, row: ReturnType<typeof makeRow>): ReactNode {
  const tables = findByType(tree, Table).filter((t) => t.props.rowKey === 'id');
  expect(tables).toHaveLength(1);
  const columns = (tables[0]!.props.columns ?? []) as Array<{
    title?: string;
    render?: (value: unknown, record: ReturnType<typeof makeRow>, index: number) => ReactNode;
  }>;
  const actionCol = columns.find((c) => c.title === '操作');
  expect(actionCol?.render).toBeDefined();
  return actionCol!.render!(undefined, row, 0);
}

function findButtonByTextInTree(node: unknown, text: string) {
  return findByType(node, Button).filter((el) => el.props.children === text);
}

type DeferredResponse = {
  promise: Promise<Response>;
  resolve: (r: Response) => void;
};

describe('AiTasksTab', () => {
  let harnesses: Array<HookHarness<Record<string, never>>>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let messageMock: MessageMock;
  let openDeferreds: Set<DeferredResponse>;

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

  function settleOpenDeferreds(): void {
    for (const d of Array.from(openDeferreds)) {
      d.resolve(jsonResponse({ code: 0, data: { started: 0 } }));
    }
    openDeferreds.clear();
  }

  function getCalls(): Array<[string, RequestInit | undefined]> {
    return fetchMock.mock.calls
      .filter(
        ([input, init]) =>
          String(input).startsWith('/api/admin/ai-tasks?') &&
          (!init || !init.method || init.method === 'GET'),
      )
      .map(([input, init]) => [String(input), init as RequestInit | undefined]);
  }

  function currentTableDataSource(tree: unknown): Array<ReturnType<typeof makeRow>> {
    const tables = findByType(tree, Table).filter((t) => t.props.rowKey === 'id');
    expect(tables).toHaveLength(1);
    return tables[0]!.props.dataSource as Array<ReturnType<typeof makeRow>>;
  }

  beforeEach(() => {
    harnesses = [];
    openDeferreds = new Set();
    mocks.sessionState.permissions = [{ resource: 'AI_USAGE', actions: ['READ', 'UPDATE'] }];
    mocks.listAdminAiTasks.mockReset();
    mocks.listAdminAiTasks.mockImplementation(async () => ({
      list: [makeRow('task-failed-1', 'FAILED')],
      total: 1,
      page: 1,
      pageSize: 20,
      counts: { ...COUNTS },
    }));
    messageMock = {
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
    };
    // GET 请求真实调用 app/api/admin/ai-tasks/route.ts 的 GET（走真实 zod 校验），确保不会 400
    fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('/api/admin/ai-tasks?') && method === 'GET') {
        return listGET(new Request(`http://localhost${url}`, { method: 'GET' }));
      }
      if (url === '/api/admin/ai-tasks/wake' && method === 'POST') {
        return jsonResponse({ code: 0, data: { started: 3 } });
      }
      if (url.endsWith('/retry') && method === 'POST') {
        return jsonResponse({ code: 0, data: { taskId: 'task-failed-1', status: 'PENDING' } });
      }
      return jsonResponse({ code: 404, message: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    settleOpenDeferreds();
    for (const harness of harnesses.splice(0)) harness.unmount();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('6 张统计卡点击发出的 query 与计数口径精确一致、清空旧筛选且全部通过后端 zod 校验', async () => {
    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();
    expect(messageMock.error).not.toHaveBeenCalled();

    // 先制造脏筛选：点今日失败带上 from，再输入关键词与类型（关键词保留 from）
    (getCardByTitle(harness.tree, '今日失败').props.onClick as () => void)();
    await harness.flush();
    const kindSelect = findByType(harness.tree, Select).find(
      (s) => s.props['aria-label'] === '任务类型',
    )!;
    const search = findElements(harness.tree, (el) => el.type === Input.Search)[0]!;
    (kindSelect.props.onChange as (v: string | undefined) => void)('CONTRACT_PREFILL');
    await harness.flush();
    (search.props.onSearch as (v: string) => void)('HT-OLD');
    await harness.flush();

    const dirtyUrl = lastGetUrl(fetchMock);
    expect(dirtyUrl.searchParams.get('keyword')).toBe('HT-OLD');
    expect(dirtyUrl.searchParams.get('kind')).toBe('CONTRACT_PREFILL');
    expect(dirtyUrl.searchParams.get('from')).toMatch(ISO_Z_RE);

    const cases: Array<{
      title: string;
      present: Record<string, string>;
      absent: string[];
      expectTodayFrom?: boolean;
    }> = [
      {
        title: '立即待跑',
        present: { bucket: 'pendingNow' },
        absent: ['status', 'from', 'kind', 'keyword'],
      },
      {
        title: '退避待重试',
        present: { bucket: 'pendingRetry' },
        absent: ['status', 'from', 'kind', 'keyword'],
      },
      {
        title: '执行中',
        present: { status: 'RUNNING' },
        absent: ['bucket', 'from', 'kind', 'keyword'],
      },
      {
        title: '疑似悬挂',
        present: { status: 'STALLED' },
        absent: ['bucket', 'from', 'kind', 'keyword'],
      },
      {
        title: '今日成功',
        present: { status: 'SUCCEEDED' },
        absent: ['bucket', 'kind', 'keyword'],
        expectTodayFrom: true,
      },
      {
        title: '今日失败',
        present: { status: 'FAILED' },
        absent: ['bucket', 'kind', 'keyword'],
        expectTodayFrom: true,
      },
    ];

    for (const c of cases) {
      (getCardByTitle(harness.tree, c.title).props.onClick as () => void)();
      await harness.flush();
      const url = lastGetUrl(fetchMock);
      for (const [k, v] of Object.entries(c.present)) {
        expect(url.searchParams.get(k)).toBe(v);
      }
      for (const k of c.absent) {
        expect(url.searchParams.has(k)).toBe(false);
      }
      if (c.expectTodayFrom) {
        const from = url.searchParams.get('from');
        expect(from).toMatch(ISO_Z_RE);
        // 东八区 0 点对应 UTC 前一天 16:00
        expect(from!.endsWith('T16:00:00.000Z')).toBe(true);
      } else {
        expect(url.searchParams.has('from')).toBe(false);
      }
      expect(Number(url.searchParams.get('page'))).toBe(1);
      expect(messageMock.error).not.toHaveBeenCalled();
    }

    // 所有组件发出的 GET 请求均真实命中路由且未返回 400
    const statuses: number[] = [];
    for (const [input, init] of fetchMock.mock.calls) {
      if (String(input).startsWith('/api/admin/ai-tasks?') && (!init || !init.method || init.method === 'GET')) {
        const res = await listGET(new Request(`http://localhost${String(input)}`));
        statuses.push(res.status);
      }
    }
    expect(statuses.length).toBeGreaterThan(6);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('手动切换状态下拉清空 bucket 与 from，清空状态恢复全部', async () => {
    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();

    (getCardByTitle(harness.tree, '今日失败').props.onClick as () => void)();
    await harness.flush();

    const statusSelect = findByType(harness.tree, Select).find(
      (s) => s.props['aria-label'] === '任务状态',
    )!;
    (statusSelect.props.onChange as (v: string | undefined) => void)('PENDING');
    await harness.flush();
    let url = lastGetUrl(fetchMock);
    expect(url.searchParams.get('status')).toBe('PENDING');
    expect(url.searchParams.has('bucket')).toBe(false);
    expect(url.searchParams.has('from')).toBe(false);

    (statusSelect.props.onChange as (v: string | undefined) => void)(undefined);
    await harness.flush();
    url = lastGetUrl(fetchMock);
    expect(url.searchParams.has('status')).toBe(false);
    expect(url.searchParams.has('bucket')).toBe(false);
    expect(url.searchParams.has('from')).toBe(false);
  });

  it('无 AI_USAGE.UPDATE 权限时不渲染重试与立即唤醒队列处理', async () => {
    mocks.sessionState.permissions = [{ resource: 'AI_USAGE', actions: ['READ'] }];
    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();

    expect(findButtonByTextInTree(harness.tree, '立即唤醒队列处理')).toHaveLength(0);
    expect(
      findButtonByTextInTree(renderActionCell(harness.tree, makeRow('task-failed-1', 'FAILED')), '重试'),
    ).toHaveLength(0);

    mocks.sessionState.permissions = [{ resource: 'AI_USAGE', actions: ['READ', 'UPDATE'] }];
    await harness.updateProps({});
    expect(findButtonByTextInTree(harness.tree, '立即唤醒队列处理')).toHaveLength(1);
    expect(
      findButtonByTextInTree(renderActionCell(harness.tree, makeRow('task-failed-1', 'FAILED')), '重试'),
    ).toHaveLength(1);
  });

  it('重试按钮与 Popconfirm 阻断行点击冒泡，确认后 POST retry 并提示成功', async () => {
    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();

    const row = makeRow('task-failed-1', 'FAILED');
    const cell = renderActionCell(harness.tree, row);
    const retryBtn = findButtonByTextInTree(cell, '重试')[0]!;
    const popconfirm = findByType(cell, Popconfirm)[0]!;

    let btnStopped = 0;
    (retryBtn.props.onClick as (e: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {
        btnStopped += 1;
      },
    });
    expect(btnStopped).toBe(1);
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/retry'))).toBe(false);

    let cancelStopped = 0;
    (popconfirm.props.onCancel as (e?: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {
        cancelStopped += 1;
      },
    });
    expect(cancelStopped).toBe(1);

    let confirmStopped = 0;
    (popconfirm.props.onConfirm as (e?: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {
        confirmStopped += 1;
      },
    });
    await harness.flush();

    expect(confirmStopped).toBe(1);
    const retryCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/retry'));
    expect(retryCalls).toHaveLength(1);
    expect(String(retryCalls[0]![0])).toBe('/api/admin/ai-tasks/task-failed-1/retry');
    expect(retryCalls[0]![1]?.method).toBe('POST');
    expect(messageMock.success).toHaveBeenCalledWith('已重新加入队列');

    // 点击行本身会打开详情 Drawer，且 Drawer 使用 size 而非 width
    const tables = findByType(harness.tree, Table).filter((t) => t.props.rowKey === 'id');
    const onRow = tables[0]!.props.onRow as (r: ReturnType<typeof makeRow>) => {
      onClick: () => void;
    };
    onRow(row).onClick();
    await harness.flush();
    const drawer = findByType(harness.tree, Drawer)[0]!;
    expect(drawer.props.open).toBe(true);
    expect(drawer.props.size).toBe(620);
    expect(drawer.props).not.toHaveProperty('width');
  });

  it('队列已在处理时唤醒返回 alreadyRunning 显示 info 提示且不弹 success 并刷新列表', async () => {
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('/api/admin/ai-tasks?') && method === 'GET') {
        return jsonResponse({
          code: 0,
          data: { list: [], total: 0, page: 1, pageSize: 20, counts: COUNTS },
        });
      }
      if (url === '/api/admin/ai-tasks/wake' && method === 'POST') {
        return jsonResponse({ code: 0, data: { started: 0, alreadyRunning: true } });
      }
      return jsonResponse({ code: 404, message: 'not found' }, 404);
    });

    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();

    const getCountBefore = fetchMock.mock.calls.filter(
      ([u, init]) => String(u).startsWith('/api/admin/ai-tasks?') && (!init?.method || init.method === 'GET'),
    ).length;
    const wakePopconfirm = findByType(harness.tree, Popconfirm).find(
      (p) => p.props.title === '确认立即唤醒队列处理待跑任务？',
    )!;
    expect(wakePopconfirm).toBeDefined();
    (wakePopconfirm.props.onConfirm as (e?: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {},
    });
    await harness.flush();

    expect(messageMock.info).toHaveBeenCalledWith('队列正在处理中，无需重复唤醒');
    expect(messageMock.success).not.toHaveBeenCalled();
    expect(messageMock.error).not.toHaveBeenCalled();
    const getCountAfter = fetchMock.mock.calls.filter(
      ([u, init]) => String(u).startsWith('/api/admin/ai-tasks?') && (!init?.method || init.method === 'GET'),
    ).length;
    expect(getCountAfter).toBeGreaterThan(getCountBefore);
  });

  it('唤醒 POST 在途期间切换状态筛选为 FAILED，完成后仍按最新筛选刷新', async () => {
    const pendingRow = makeRow('task-pending-init', 'PENDING');
    const failedRow = makeRow('task-failed-1', 'FAILED');
    const wakeDeferred = deferredResponse();
    const noPollCounts = { ...COUNTS, pendingNow: 0, running: 0 };

    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('/api/admin/ai-tasks?') && method === 'GET') {
        const status = new URL(`http://localhost${url}`).searchParams.get('status');
        const list = status === 'FAILED' ? [failedRow] : [pendingRow];
        return listGET(
          new Request(`http://localhost${url}`, { method: 'GET' }),
        ).then(async (res) => {
          expect(res.status).toBe(200);
          return jsonResponse({
            code: 0,
            data: { list, total: list.length, page: 1, pageSize: 20, counts: noPollCounts },
          });
        });
      }
      if (url === '/api/admin/ai-tasks/wake' && method === 'POST') {
        return wakeDeferred.promise;
      }
      return jsonResponse({ code: 404, message: 'not found' }, 404);
    });

    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();
    expect(lastGetUrl(fetchMock).searchParams.has('status')).toBe(false);
    expect(currentTableDataSource(harness.tree).map((r) => r.id)).toEqual(['task-pending-init']);

    // a. 触发 wake，POST 挂起不 resolve
    const wakePopconfirm = findByType(harness.tree, Popconfirm).find(
      (p) => p.props.title === '确认立即唤醒队列处理待跑任务？',
    )!;
    expect(wakePopconfirm).toBeDefined();
    (wakePopconfirm.props.onConfirm as (e?: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {},
    });
    await harness.flush();
    expect(
      fetchMock.mock.calls.some(
        ([u, init]) => String(u) === '/api/admin/ai-tasks/wake' && init?.method === 'POST',
      ),
    ).toBe(true);

    // b. POST 在途期间修改状态筛选为 FAILED 并等待 GET 完成
    const statusSelect = findByType(harness.tree, Select).find(
      (s) => s.props['aria-label'] === '任务状态',
    )!;
    (statusSelect.props.onChange as (v: string | undefined) => void)('FAILED');
    await harness.flush();
    expect(lastGetUrl(fetchMock).searchParams.get('status')).toBe('FAILED');
    expect(currentTableDataSource(harness.tree).map((r) => r.id)).toEqual(['task-failed-1']);

    // c. resolve 挂起的 POST
    const getCountBeforeResolve = getCalls().length;
    const failedGetCountBeforeResolve = getCalls().filter(
      ([u]) => new URL(`http://localhost${u}`).searchParams.get('status') === 'FAILED',
    ).length;
    expect(failedGetCountBeforeResolve).toBe(1);
    wakeDeferred.resolve(jsonResponse({ code: 0, data: { started: 2 } }));
    await harness.flush();

    // d. 新发出的最后一次 GET 仍带 status=FAILED，表格不被旧筛选数据覆盖
    expect(getCalls().length).toBeGreaterThan(getCountBeforeResolve);
    expect(
      getCalls().filter(
        ([u]) => new URL(`http://localhost${u}`).searchParams.get('status') === 'FAILED',
      ).length,
    ).toBe(failedGetCountBeforeResolve + 1);
    expect(lastGetUrl(fetchMock).searchParams.get('status')).toBe('FAILED');
    expect(currentTableDataSource(harness.tree).map((r) => r.id)).toEqual(['task-failed-1']);
    expect(currentTableDataSource(harness.tree).map((r) => r.status)).toEqual(['FAILED']);
    expect(messageMock.success).toHaveBeenCalledWith('已唤醒队列，本次启动处理 2 个任务');
    expect(messageMock.error).not.toHaveBeenCalled();

    settleOpenDeferreds();
    await harness.flush();
    harness.unmount();
  });

  it('重试 POST 在途期间切换状态筛选为 RUNNING，完成后仍按最新筛选刷新', async () => {
    const failedRow = makeRow('task-failed-1', 'FAILED');
    const runningRow = makeRow('task-running-1', 'RUNNING');
    const retryDeferred = deferredResponse();
    const noPollCounts = { ...COUNTS, pendingNow: 0, running: 0 };

    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('/api/admin/ai-tasks?') && method === 'GET') {
        const status = new URL(`http://localhost${url}`).searchParams.get('status');
        const list = status === 'RUNNING' ? [runningRow] : [failedRow];
        return listGET(
          new Request(`http://localhost${url}`, { method: 'GET' }),
        ).then(async (res) => {
          expect(res.status).toBe(200);
          return jsonResponse({
            code: 0,
            data: { list, total: list.length, page: 1, pageSize: 20, counts: noPollCounts },
          });
        });
      }
      if (url.endsWith('/retry') && method === 'POST') {
        return retryDeferred.promise;
      }
      return jsonResponse({ code: 404, message: 'not found' }, 404);
    });

    const harness = new HookHarness<Record<string, never>>(
      () => AiTasksTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    harnesses.push(harness);
    await harness.flush();
    expect(currentTableDataSource(harness.tree).map((r) => r.id)).toEqual(['task-failed-1']);

    // a. 触发 retry，POST 挂起不 resolve
    const retryPopconfirm = findByType(renderActionCell(harness.tree, failedRow), Popconfirm)[0]!;
    expect(retryPopconfirm).toBeDefined();
    (retryPopconfirm.props.onConfirm as (e?: { stopPropagation: () => void }) => void)({
      stopPropagation: () => {},
    });
    await harness.flush();
    expect(
      fetchMock.mock.calls.some(
        ([u, init]) => String(u).endsWith('/retry') && init?.method === 'POST',
      ),
    ).toBe(true);

    // b. POST 在途期间切换状态为 RUNNING
    const statusSelect = findByType(harness.tree, Select).find(
      (s) => s.props['aria-label'] === '任务状态',
    )!;
    (statusSelect.props.onChange as (v: string | undefined) => void)('RUNNING');
    await harness.flush();
    expect(lastGetUrl(fetchMock).searchParams.get('status')).toBe('RUNNING');
    expect(currentTableDataSource(harness.tree).map((r) => r.id)).toEqual(['task-running-1']);

    // c. resolve 挂起的 POST
    const getCountBeforeResolve = getCalls().length;
    const runningGetCountBeforeResolve = getCalls().filter(
      ([u]) => new URL(`http://localhost${u}`).searchParams.get('status') === 'RUNNING',
    ).length;
    expect(runningGetCountBeforeResolve).toBe(1);
    retryDeferred.resolve(
      jsonResponse({ code: 0, data: { taskId: 'task-failed-1', status: 'PENDING' } }),
    );
    await harness.flush();

    // d. 最后一次 GET 仍带 status=RUNNING，表格保持 RUNNING 数据
    expect(getCalls().length).toBeGreaterThan(getCountBeforeResolve);
    expect(
      getCalls().filter(
        ([u]) => new URL(`http://localhost${u}`).searchParams.get('status') === 'RUNNING',
      ).length,
    ).toBe(runningGetCountBeforeResolve + 1);
    expect(lastGetUrl(fetchMock).searchParams.get('status')).toBe('RUNNING');
    expect(currentTableDataSource(harness.tree).map((r) => r.id)).toEqual(['task-running-1']);
    expect(currentTableDataSource(harness.tree).map((r) => r.status)).toEqual(['RUNNING']);
    expect(messageMock.success).toHaveBeenCalledWith('已重新加入队列');
    expect(messageMock.error).not.toHaveBeenCalled();

    settleOpenDeferreds();
    await harness.flush();
    harness.unmount();
  });
});
