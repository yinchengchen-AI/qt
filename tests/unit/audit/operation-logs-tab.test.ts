import { Suspense, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, Descriptions, Drawer, Segmented, Tabs } from 'antd';
import { ProTable } from '@ant-design/pro-components';
import dayjs from 'dayjs';
import { PageHeader } from '@/components/ui/page-header';
import {
  OperationLogDrawer,
  type OperationLogDetail,
} from '@/components/operation-log/operation-log-drawer';
import { downloadExcel } from '@/lib/client/excel-client';
import {
  OperationLogsTab,
  type LogTabFilter,
} from '@/app/(app)/admin/operation-logs/_components/OperationLogsTab';
import type { SecurityLogFilter } from '@/app/(app)/admin/operation-logs/_components/SecurityAuditTab';
import OperationLogsPage from '@/app/(app)/admin/operation-logs/page';
import { HookHarness, findByType, findElements } from '@/tests/helpers/hook-harness';

const ProTableStub = vi.hoisted(() => function ProTableStub() {
  return null;
});

const navState = vi.hoisted(() => ({
  search: '',
  replace: vi.fn(),
}));

vi.mock('@ant-design/pro-components', () => ({
  ProTable: ProTableStub,
}));

vi.mock('@/lib/client/use-breakpoint', () => ({
  useResponsive: () => ({
    bp: null,
    md: true,
    sm: true,
    lg: true,
    isMobile: false,
    isPhone: false,
  }),
}));

vi.mock('@/lib/client/excel-client', () => ({
  downloadExcel: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: navState.replace }),
  useSearchParams: () => new URLSearchParams(navState.search),
}));

const downloadExcelMock = vi.mocked(downloadExcel);

type MessageMock = {
  success: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  warning: ReturnType<typeof vi.fn>;
  loading: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
};

function makeMessageMock(): MessageMock {
  return {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    destroy: vi.fn(),
  };
}

function makeContexts(messageMock: MessageMock) {
  return new Map<unknown, unknown>([
    [
      'app-context',
      { message: messageMock, modal: {}, notification: {} },
    ],
  ]);
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return textOf(props?.children);
  }
  return '';
}

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  } as unknown as Response;
}

const detailFixture: OperationLogDetail = {
  id: 'log-1',
  actorId: 'user-1',
  action: 'contract.update',
  entity: 'Contract',
  entityId: 'c-1',
  diff: { before: { amount: 1 }, after: { amount: 2 } },
  ip: '10.1.1.1',
  userAgent: 'vitest',
  requestId: 'req-trace-001',
  method: 'PUT',
  path: '/api/contracts/c-1',
  status: 'SUCCESS',
  errorMessage: null,
  at: '2026-12-29T08:00:00.000Z',
  actor: {
    id: 'user-1',
    name: '张三',
    employeeNo: 'E001',
    email: null,
    isSystem: false,
  },
  entityLabel: '合同',
  entityHref: '/contracts/c-1',
  entityDisplay: 'HT-001',
};

async function mountDetailBody(
  props: {
    logId: string | null;
    onClose: () => void;
    onFilterRequestId?: (requestId: string) => void;
  },
  contexts: Map<unknown, unknown>,
) {
  const drawerHarness = new HookHarness(
    (p: typeof props) => OperationLogDrawer(p),
    props,
    { contexts },
  );
  await drawerHarness.flush();

  const drawers = findByType(drawerHarness.tree, Drawer);
  expect(drawers).toHaveLength(1);
  expect('width' in drawers[0]!.props).toBe(false);
  expect('destroyOnClose' in drawers[0]!.props).toBe(false);

  const bodyEls = findElements(
    drawerHarness.tree,
    (el) => typeof el.type === 'function' && 'data' in el.props && el.props.data != null,
  );
  expect(bodyEls).toHaveLength(1);
  const bodyEl = bodyEls[0]!;
  const bodyHarness = new HookHarness(
    bodyEl.type as (p: Record<string, unknown>) => unknown,
    bodyEl.props,
    { contexts },
  );
  await bodyHarness.flush();
  return { drawerHarness, bodyHarness };
}

function getRidItemChildren(bodyTree: unknown): ReactNode {
  const descs = findByType(bodyTree, Descriptions);
  expect(descs).toHaveLength(1);
  expect(descs[0]!.props.size).not.toBe('default');
  const items = descs[0]!.props.items as Array<{ key: string; children: ReactNode }>;
  const rid = items.find((i) => i.key === 'rid');
  expect(rid, 'Descriptions 应包含 key=rid 的请求 ID 项').toBeDefined();
  return rid!.children;
}

describe('OperationLogDrawer 请求 ID 联动按钮', () => {
  let messageMock: MessageMock;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    messageMock = makeMessageMock();
    fetchMock = vi.fn(async () => jsonResponse({ code: 0, data: detailFixture }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('传入 onFilterRequestId 时渲染「查看本次请求全部日志」，点击回调 rid 并关闭抽屉', async () => {
    const onFilterRequestId = vi.fn();
    const onClose = vi.fn();
    const { drawerHarness, bodyHarness } = await mountDetailBody(
      { logId: 'log-1', onClose, onFilterRequestId },
      makeContexts(messageMock),
    );

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/operation-logs/log-1',
      expect.objectContaining({ credentials: 'include' }),
    );
    const ridChildren = getRidItemChildren(bodyHarness.tree);
    expect(textOf(ridChildren)).toContain('req-trace-001');

    const buttons = findByType(ridChildren, Button).filter(
      (b) => textOf(b.props.children) === '查看本次请求全部日志',
    );
    expect(buttons).toHaveLength(1);
    const btnProps = buttons[0]!.props as {
      type: string;
      size: string;
      onClick: () => void;
    };
    expect(btnProps.type).toBe('link');
    expect(btnProps.size).toBe('small');

    btnProps.onClick();
    expect(onFilterRequestId).toHaveBeenCalledTimes(1);
    expect(onFilterRequestId).toHaveBeenCalledWith('req-trace-001');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onFilterRequestId.mock.invocationCallOrder[0]!).toBeLessThan(
      onClose.mock.invocationCallOrder[0]!,
    );

    bodyHarness.unmount();
    drawerHarness.unmount();
  });

  it('不传 onFilterRequestId 时向后兼容：不渲染按钮但仍展示请求 ID 文本', async () => {
    const onClose = vi.fn();
    const { drawerHarness, bodyHarness } = await mountDetailBody(
      { logId: 'log-1', onClose },
      makeContexts(messageMock),
    );

    const ridChildren = getRidItemChildren(bodyHarness.tree);
    expect(findByType(ridChildren, Button)).toHaveLength(0);
    expect(textOf(ridChildren)).toContain('req-trace-001');

    bodyHarness.unmount();
    drawerHarness.unmount();
  });

  it('requestId 为 null 时即便传入回调也不渲染按钮', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 0, data: { ...detailFixture, requestId: null } }),
    );
    const { drawerHarness, bodyHarness } = await mountDetailBody(
      { logId: 'log-1', onClose: vi.fn(), onFilterRequestId: vi.fn() },
      makeContexts(messageMock),
    );

    const ridChildren = getRidItemChildren(bodyHarness.tree);
    expect(findByType(ridChildren, Button)).toHaveLength(0);
    expect(textOf(ridChildren).trim()).toBe('—');

    bodyHarness.unmount();
    drawerHarness.unmount();
  });
});

type TabProps = {
  initialFilter?: LogTabFilter;
  onConsumeInitialFilter?: () => void;
};

type ProTablePropsLike = {
  params?: Record<string, unknown>;
  columns: Array<{
    dataIndex?: string;
    title?: ReactNode;
    hideInTable?: boolean;
    search?: { transform?: (value: unknown) => Record<string, unknown> };
  }>;
  actionRef: { current?: unknown };
  formRef: { current?: unknown };
  toolBarRender: () => ReactNode[];
  request: (
    params: Record<string, unknown>,
    sort?: Record<string, string>,
  ) => Promise<{ data: unknown[]; total: number; success: boolean }>;
};

describe('OperationLogsTab 预设、requestId 与联动行为', () => {
  let messageMock: MessageMock;
  let contexts: Map<unknown, unknown>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    messageMock = makeMessageMock();
    contexts = makeContexts(messageMock);
    downloadExcelMock.mockReset();
    downloadExcelMock.mockResolvedValue(undefined);
    fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.startsWith('/api/operation-logs/meta')) {
        return jsonResponse({ code: 0, data: { entities: [], actions: [], actors: [] } });
      }
      if (url.startsWith('/api/operation-logs?')) {
        return jsonResponse({
          code: 0,
          data: { list: [], total: 0, page: 1, pageSize: 20 },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function mountTab(props: TabProps = {}) {
    const harness = new HookHarness(
      (p: TabProps) => OperationLogsTab(p),
      props,
      { contexts },
    );
    await harness.flush();
    return harness;
  }

  function getTableProps(harness: HookHarness<TabProps>): ProTablePropsLike {
    const tables = findByType(harness.tree, ProTable);
    expect(tables).toHaveLength(1);
    return tables[0]!.props as unknown as ProTablePropsLike;
  }

  function getSegmented(harness: HookHarness<TabProps>) {
    const segs = findByType(harness.tree, Segmented);
    expect(segs).toHaveLength(1);
    return segs[0]!.props as unknown as {
      value: string;
      onChange: (v: string | number) => void;
      options: Array<{ value: string; label: string }>;
    };
  }

  /**
   * 模拟 ProTable 3.1.12-0 真实提交/合并合约（Table.js:254-259, 301-308, 550-566）：
   * - antd Form store（`values`）只由 setFieldsValue/resetFields 修改；
   * - `formSearchRef.current` 只由 submit()（模拟 ProForm validateFields -> transform -> onFormSearchSubmit）整体替换，
   *   setFieldsValue / resetFields 不会改它；
   * - 真实 request 收到的 actionParams 合并顺序为
   *   `{ current, pageSize, ...formSearchRef.current, ...props.params }`，reload() 同样只读 formSearchRef 而不读 form store；
   *   因此旧实现若只 setFieldsValue 后调 reload（不 submit），合并参数里没有新表单值，fetch URL 断言必然失败。
   */
  function createProTableSubmitSimulator(harness: HookHarness<TabProps>) {
    const values: Record<string, unknown> = {};
    const formSearchRef: { current: Record<string, unknown> } = { current: {} };
    const pendingTasks: Promise<unknown>[] = [];
    const errors: unknown[] = [];

    const getLiveProps = (): ProTablePropsLike => {
      const tables = findByType(harness.tree, ProTable);
      expect(tables).toHaveLength(1);
      return tables[0]!.props as unknown as ProTablePropsLike;
    };

    const runFetchCycle = (): Promise<unknown> => {
      const live = getLiveProps();
      const actionParams: Record<string, unknown> = {
        current: 1,
        pageSize: 20,
        ...formSearchRef.current,
        ...(live.params ?? {}),
      };
      const task = live.request(actionParams, { at: 'descend' }).then(
        () => undefined,
        (e: unknown) => {
          errors.push(e);
        },
      );
      pendingTasks.push(task);
      return task;
    };

    // antd FormInstance.submit() 返回 void；内部 validateFields 异步微任务后走 onFormSearchSubmit
    const submitSpy = vi.fn(() => {
      const task = Promise.resolve().then(() => {
        const nextSearch: Record<string, unknown> = { ...values };
        // 调用组件真实列定义上的 search.transform（如 atRange -> from/to）
        for (const col of getLiveProps().columns) {
          if (
            typeof col.dataIndex === 'string' &&
            col.search?.transform &&
            col.dataIndex in nextSearch
          ) {
            const transformed = col.search.transform(nextSearch[col.dataIndex]);
            delete nextSearch[col.dataIndex];
            Object.assign(nextSearch, transformed);
          }
        }
        formSearchRef.current = nextSearch;
        return runFetchCycle();
      });
      pendingTasks.push(task);
    });

    const reloadSpy = vi.fn(() => runFetchCycle());
    const resetSpy = vi.fn(() => {
      for (const k of Object.keys(values)) delete values[k];
    });
    const formStore = {
      getFieldsValue: () => ({ ...values }),
      setFieldsValue: (patch: Record<string, unknown>) => {
        Object.assign(values, patch);
      },
      resetFields: resetSpy,
      submit: submitSpy,
    };

    return {
      values,
      formSearchRef,
      errors,
      submitSpy,
      reloadSpy,
      resetSpy,
      attach() {
        const live = getLiveProps();
        live.formRef.current = formStore;
        live.actionRef.current = { reload: reloadSpy };
      },
      async settle() {
        for (let i = 0; i < 20; i++) {
          if (pendingTasks.length > 0) {
            const batch = pendingTasks.splice(0, pendingTasks.length);
            await Promise.all(batch);
          }
          await harness.flush();
          if (pendingTasks.length === 0) return;
        }
        throw new Error('ProTable simulator settle did not converge');
      },
    };
  }

  function listRequestUrls(fetchMockFn: ReturnType<typeof vi.fn>): string[] {
    return fetchMockFn.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.startsWith('/api/operation-logs?'));
  }

  it('渲染 6 项预设 Segmented 与唯一 requestId 搜索列；request 透传 preset/requestId/from/to/排序', async () => {
    const harness = await mountTab();
    const seg = getSegmented(harness);
    expect(seg.value).toBe('all');
    expect(seg.options.map((o) => [o.value, o.label])).toEqual([
      ['all', '全部'],
      ['failure', '仅失败'],
      ['auth', '登录与安全'],
      ['delete', '删除与作废'],
      ['role', '角色与账号'],
      ['dict', '字典与参数'],
    ]);

    expect(findByType(harness.tree, PageHeader)).toHaveLength(0);

    const table = getTableProps(harness);
    const requestIdCols = table.columns.filter((c) => c.dataIndex === 'requestId');
    expect(requestIdCols).toHaveLength(1);
    expect(requestIdCols[0]!.hideInTable).toBe(true);
    expect(requestIdCols[0]!.title).toBe('请求 ID');
    expect(table.params).toEqual({ preset: 'all' });

    await table.request(
      {
        current: 2,
        pageSize: 50,
        requestId: 'req-q-1',
        keyword: 'HT-1',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-02T00:00:00.000Z',
      },
      { at: 'descend' },
    );
    const firstUrl = new URL(
      String(fetchMock.mock.calls.at(-1)![0]),
      'http://localhost',
    );
    expect(firstUrl.pathname).toBe('/api/operation-logs');
    expect(firstUrl.searchParams.has('preset')).toBe(false);
    expect(firstUrl.searchParams.get('requestId')).toBe('req-q-1');
    expect(firstUrl.searchParams.get('keyword')).toBe('HT-1');
    expect(firstUrl.searchParams.get('from')).toBe('2026-12-01T00:00:00.000Z');
    expect(firstUrl.searchParams.get('to')).toBe('2026-12-02T00:00:00.000Z');
    expect(firstUrl.searchParams.get('page')).toBe('2');
    expect(firstUrl.searchParams.get('pageSize')).toBe('50');
    expect(firstUrl.searchParams.get('sortBy')).toBe('at');
    expect(firstUrl.searchParams.get('sortOrder')).toBe('desc');

    getSegmented(harness).onChange('failure');
    await harness.flush();
    expect(getSegmented(harness).value).toBe('failure');
    expect(getTableProps(harness).params).toEqual({ preset: 'failure' });

    await getTableProps(harness).request({ current: 1, pageSize: 20 }, {});
    const secondUrl = new URL(
      String(fetchMock.mock.calls.at(-1)![0]),
      'http://localhost',
    );
    expect(secondUrl.searchParams.get('preset')).toBe('failure');
    harness.unmount();
  });

  it('导出 Excel 位于 ProTable toolBarRender（key=export），带当前表单、requestId、preset 与 atRange 展开且去掉分页', async () => {
    const harness = await mountTab();
    getSegmented(harness).onChange('dict');
    await harness.flush();

    const table = getTableProps(harness);
    table.formRef.current = {
      getFieldsValue: () => ({
        entity: 'Dictionary',
        requestId: 'req-export-1',
        atRange: [
          dayjs('2026-12-01T00:00:00.000Z'),
          dayjs('2026-12-05T12:00:00.000Z'),
        ],
      }),
    };
    const toolbar = table.toolBarRender();
    expect(toolbar).toHaveLength(1);
    const exportBtn = toolbar[0] as ReactElement<Record<string, unknown>>;
    expect(exportBtn.key).toBe('export');
    expect(textOf(exportBtn.props.children)).toBe('导出 Excel');

    await (exportBtn.props.onClick as () => Promise<void>)();
    await harness.flush();

    expect(downloadExcelMock).toHaveBeenCalledTimes(1);
    const [url, filename] = downloadExcelMock.mock.calls[0]!;
    expect(filename).toBe('操作日志.xlsx');
    expect(String(url).startsWith('/api/operation-logs/export?')).toBe(true);
    const qs = new URL(String(url), 'http://localhost').searchParams;
    expect(qs.get('preset')).toBe('dict');
    expect(qs.get('requestId')).toBe('req-export-1');
    expect(qs.get('entity')).toBe('Dictionary');
    expect(qs.get('from')).toBe('2026-12-01T00:00:00.000Z');
    expect(qs.get('to')).toBe('2026-12-05T12:00:00.000Z');
    expect(qs.has('page')).toBe(false);
    expect(qs.has('pageSize')).toBe(false);
    harness.unmount();
  });

  it('抽屉 onFilterRequestId 真实回调经 submit 写入 formSearchRef，最终 fetch URL 含 requestId 且 preset=all、保留其它表单筛选与 atRange transform', async () => {
    const harness = await mountTab();
    const sim = createProTableSubmitSimulator(harness);
    sim.attach();

    // 预置用户已有表单筛选（已提交过一次，进入 formSearchRef）
    sim.values.keyword = 'old-kw';
    sim.values.entity = 'Contract';
    sim.submitSpy();
    await sim.settle();
    expect(listRequestUrls(fetchMock).length).toBeGreaterThan(0);

    getSegmented(harness).onChange('auth');
    await harness.flush();
    expect(getTableProps(harness).params).toEqual({ preset: 'auth' });

    sim.values.atRange = [
      dayjs('2026-12-01T00:00:00.000Z'),
      dayjs('2026-12-03T12:00:00.000Z'),
    ];
    fetchMock.mockClear();
    sim.reloadSpy.mockClear();
    sim.submitSpy.mockClear();

    const drawers = findByType(harness.tree, OperationLogDrawer);
    expect(drawers).toHaveLength(1);
    const onFilterRequestId = drawers[0]!.props.onFilterRequestId as (
      rid: string,
    ) => void;
    expect(typeof onFilterRequestId).toBe('function');

    onFilterRequestId('req-chain-99');
    await harness.flush();
    await sim.settle();

    expect(sim.submitSpy).toHaveBeenCalledTimes(1);
    expect(sim.reloadSpy).not.toHaveBeenCalled();
    expect(sim.errors).toEqual([]);

    const urls = listRequestUrls(fetchMock);
    expect(urls.length).toBeGreaterThan(0);
    const qs = new URL(urls.at(-1)!, 'http://x').searchParams;
    expect(qs.get('requestId')).toBe('req-chain-99');
    expect(qs.get('preset')).toBeNull();
    expect(qs.get('keyword')).toBe('old-kw');
    expect(qs.get('entity')).toBe('Contract');
    expect(qs.get('from')).toBe('2026-12-01T00:00:00.000Z');
    expect(qs.get('to')).toBe('2026-12-03T12:00:00.000Z');
    expect(getSegmented(harness).value).toBe('all');
    harness.unmount();
  });

  it('initialFilter 联动经 submit 发出含全部字段的真实请求，且在网络未返回时同步 consume、清旧搜索字段', async () => {
    const harness = await mountTab();
    const sim = createProTableSubmitSimulator(harness);
    sim.attach();

    // 先留下旧表单与旧 formSearch（尤其旧 requestId / 旧 keyword），验证 reset + 整体替换清掉残留
    sim.values.keyword = 'stale-kw';
    sim.values.requestId = 'stale-req';
    sim.values.ip = '9.9.9.9';
    sim.submitSpy();
    await sim.settle();
    sim.submitSpy.mockClear();
    sim.reloadSpy.mockClear();

    fetchMock.mockClear();
    let releaseGate!: (r: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      releaseGate = resolve;
    });
    fetchMock.mockImplementationOnce(() => gate);

    const onConsume = vi.fn();
    await harness.updateProps({
      initialFilter: {
        entity: 'Auth',
        keyword: 'E001',
        status: 'FAILURE',
        ip: '10.1',
        preset: 'auth',
      },
      onConsumeInitialFilter: onConsume,
    });

    // 网络响应尚未 release，consume 必须已经同步执行（submit 之后、不等请求 settle）
    expect(sim.submitSpy).toHaveBeenCalledTimes(1);
    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(sim.submitSpy.mock.invocationCallOrder[0]!).toBeLessThan(
      onConsume.mock.invocationCallOrder[0]!,
    );
    expect(sim.reloadSpy).not.toHaveBeenCalled();

    // 父组件 consume 后立即把 initialFilter 置 undefined：不应触发 resetFields 清掉已提交表单值
    await harness.updateProps({
      initialFilter: undefined,
      onConsumeInitialFilter: onConsume,
    });
    expect(sim.resetSpy).toHaveBeenCalledTimes(1);
    expect(onConsume).toHaveBeenCalledTimes(1);

    releaseGate(
      jsonResponse({ code: 0, data: { list: [], total: 0, page: 1, pageSize: 20 } }),
    );
    await sim.settle();

    expect(sim.errors).toEqual([]);
    const urls = listRequestUrls(fetchMock);
    expect(urls.length).toBeGreaterThan(0);
    const qs = new URL(urls.at(-1)!, 'http://x').searchParams;
    expect(qs.get('entity')).toBe('Auth');
    expect(qs.get('keyword')).toBe('E001');
    expect(qs.get('status')).toBe('FAILURE');
    expect(qs.get('ip')).toBe('10.1');
    expect(qs.get('preset')).toBe('auth');
    expect(qs.get('requestId')).toBeNull();
    expect(qs.get('action')).toBeNull();
    expect(getSegmented(harness).value).toBe('auth');
    expect(onConsume).toHaveBeenCalledTimes(1);
    harness.unmount();
  });

  it('initialFilter.action 在 meta actions 尚未提供候选时也经 submit 发出带 action 的请求', async () => {
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input);
      if (url.startsWith('/api/operation-logs/meta')) {
        return new Promise<Response>(() => {});
      }
      if (url.startsWith('/api/operation-logs?')) {
        return jsonResponse({
          code: 0,
          data: { list: [], total: 0, page: 1, pageSize: 20 },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    const harness = await mountTab();
    const sim = createProTableSubmitSimulator(harness);
    sim.attach();
    fetchMock.mockClear();

    const onConsume = vi.fn();
    await harness.updateProps({
      initialFilter: { action: 'AI_BUDGET_WARNING' },
      onConsumeInitialFilter: onConsume,
    });
    await sim.settle();

    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(sim.submitSpy).toHaveBeenCalledTimes(1);
    expect(sim.errors).toEqual([]);
    const urls = listRequestUrls(fetchMock);
    expect(urls.length).toBeGreaterThan(0);
    const qs = new URL(urls.at(-1)!, 'http://x').searchParams;
    expect(qs.get('action')).toBe('AI_BUDGET_WARNING');
    harness.unmount();
  });

  it('连续两次 initialFilter 按最后一次提交；submit 返回 reject 时同步 consume 且不产生未处理拒绝', async () => {
    const harness = await mountTab();
    const sim = createProTableSubmitSimulator(harness);
    sim.attach();

    const consume1 = vi.fn();
    const consume2 = vi.fn();
    await harness.updateProps({
      initialFilter: { entity: 'Auth', keyword: 'first' },
      onConsumeInitialFilter: consume1,
    });
    await harness.updateProps({
      initialFilter: { entity: 'Contract', keyword: 'second', requestId: 'req-b' },
      onConsumeInitialFilter: consume2,
    });
    await sim.settle();
    expect(consume1).toHaveBeenCalledTimes(1);
    expect(consume2).toHaveBeenCalledTimes(1);
    expect(sim.errors).toEqual([]);

    const qs = new URL(listRequestUrls(fetchMock).at(-1)!, 'http://x').searchParams;
    expect(qs.get('entity')).toBe('Contract');
    expect(qs.get('keyword')).toBe('second');
    expect(qs.get('requestId')).toBe('req-b');
    expect(qs.get('preset')).toBeNull();

    sim.submitSpy.mockReturnValueOnce(Promise.reject(new Error('validate failed')) as never);
    const consume3 = vi.fn();
    await harness.updateProps({
      initialFilter: { keyword: 'third' },
      onConsumeInitialFilter: consume3,
    });
    expect(consume3).toHaveBeenCalledTimes(1);
    await harness.flush();
    harness.unmount();
  });
});

describe('审计日志三 Tab 容器 page.tsx', () => {
  beforeEach(() => {
    navState.search = '';
    navState.replace.mockReset();
  });

  async function mountContainer() {
    const outer = new HookHarness(() => OperationLogsPage(), {}, {});
    await outer.flush();
    const suspenses = findByType(outer.tree, Suspense);
    expect(suspenses).toHaveLength(1);
    const innerEl = suspenses[0]!.props.children as ReactElement;
    expect(typeof innerEl.type).toBe('function');
    const inner = new HookHarness(
      innerEl.type as (p: Record<string, never>) => unknown,
      {} as Record<string, never>,
      {},
    );
    await inner.flush();
    return { outer, inner };
  }

  function getTabsProps(inner: HookHarness<Record<string, never>>) {
    const tabs = findByType(inner.tree, Tabs);
    expect(tabs).toHaveLength(1);
    return tabs[0]!.props as unknown as {
      activeKey: string;
      onChange: (key: string) => void;
      items: Array<{
        key: string;
        label: string;
        children: ReactElement<Record<string, unknown>>;
      }>;
      tabPosition?: unknown;
      destroyInactiveTabPane?: unknown;
    };
  }

  it('默认与非法 tab 参数回落到 logs，三个 Tab 文案/key 正确且切换调用 router.replace', async () => {
    for (const search of ['', 'tab=unknown-tab']) {
      navState.search = search;
      const { outer, inner } = await mountContainer();
      const props = getTabsProps(inner);
      expect(props.activeKey).toBe('logs');
      expect(props.items.map((i) => [i.key, i.label])).toEqual([
        ['logs', '操作日志'],
        ['security', '安全审计'],
        ['retention', '留存治理'],
      ]);
      expect(props.tabPosition).toBeUndefined();
      expect(props.destroyInactiveTabPane).toBeUndefined();

      const headers = findByType(inner.tree, PageHeader);
      expect(headers).toHaveLength(1);
      expect(headers[0]!.props.title).toBe('审计日志');

      props.onChange('security');
      expect(navState.replace).toHaveBeenCalledWith('/admin/operation-logs?tab=security');

      inner.unmount();
      outer.unmount();
      navState.replace.mockClear();
    }
  });

  it('支持 URL 初始筛选参数，安全审计 onViewLogs 写入 pendingFilter 并跳回 logs，consume 回调引用稳定', async () => {
    navState.search = 'tab=logs&preset=failure&keyword=HT1&action=AI_BUDGET_WARNING';
    const { outer, inner } = await mountContainer();

    const items0 = getTabsProps(inner).items;
    const logsChild0 = items0[0]!.children;
    expect(logsChild0.props.initialFilter).toEqual({
      preset: 'failure',
      keyword: 'HT1',
      action: 'AI_BUDGET_WARNING',
    });
    const consume0 = logsChild0.props.onConsumeInitialFilter as () => void;
    expect(typeof consume0).toBe('function');

    const securityChild = items0.find((i) => i.key === 'security')!.children;
    const onViewLogs = securityChild.props.onViewLogs as (f: SecurityLogFilter) => void;
    onViewLogs({ entity: 'Auth', keyword: 'E001' });
    await inner.flush();

    expect(navState.replace).toHaveBeenCalledWith('/admin/operation-logs?tab=logs');
    const items1 = getTabsProps(inner).items;
    expect(items1[0]!.children.props.initialFilter).toEqual({
      entity: 'Auth',
      keyword: 'E001',
    });
    expect(items1[0]!.children.props.onConsumeInitialFilter).toBe(consume0);

    (items1[0]!.children.props.onConsumeInitialFilter as () => void)();
    await inner.flush();
    const items2 = getTabsProps(inner).items;
    expect(items2[0]!.children.props.initialFilter).toBeUndefined();
    expect(items2[0]!.children.props.onConsumeInitialFilter).toBe(consume0);

    inner.unmount();
    outer.unmount();
  });
});
