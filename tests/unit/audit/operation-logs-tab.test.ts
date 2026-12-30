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
  columns: Array<{ dataIndex?: string; title?: ReactNode; hideInTable?: boolean }>;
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

  it('抽屉 onFilterRequestId 回调重置 preset 为 all、写入 requestId 并延迟触发 reload', async () => {
    const harness = await mountTab();
    const reload = vi.fn().mockResolvedValue(undefined);
    const setFieldsValue = vi.fn();
    const table = getTableProps(harness);
    table.actionRef.current = { reload };
    table.formRef.current = { setFieldsValue, resetFields: vi.fn() };

    getSegmented(harness).onChange('auth');
    await harness.flush();
    expect(getTableProps(harness).params).toEqual({ preset: 'auth' });

    const drawers = findByType(harness.tree, OperationLogDrawer);
    expect(drawers).toHaveLength(1);
    const onFilterRequestId = drawers[0]!.props.onFilterRequestId as (
      rid: string,
    ) => void;
    expect(typeof onFilterRequestId).toBe('function');

    onFilterRequestId('req-drawer-9');
    expect(setFieldsValue).toHaveBeenCalledWith({ requestId: 'req-drawer-9' });
    expect(reload).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 80));
    await harness.flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(getSegmented(harness).value).toBe('all');
    expect(getTableProps(harness).params).toEqual({ preset: 'all' });
    harness.unmount();
  });

  it('initialFilter 联动先 reset/setFields 再在定时器内先 reload 后 consume；consume 清空 initialFilter 不清表单；reload 拒绝仍 consume', async () => {
    const harness = await mountTab();
    const order: string[] = [];
    const resetFields = vi.fn(() => {
      order.push('reset');
    });
    const setFieldsValue = vi.fn(() => {
      order.push('setFields');
    });
    const reload = vi.fn(() => {
      order.push('reload');
      return Promise.resolve();
    });
    const table = getTableProps(harness);
    table.formRef.current = { resetFields, setFieldsValue };
    table.actionRef.current = { reload };

    const onConsume = vi.fn(() => {
      order.push('consume');
    });
    await harness.updateProps({
      initialFilter: {
        preset: 'auth',
        keyword: 'E001',
        ip: '1.2.3.4',
        entity: 'Auth',
        status: 'FAILURE',
        requestId: 'req-init-1',
      },
      onConsumeInitialFilter: onConsume,
    });

    expect(resetFields).toHaveBeenCalledTimes(1);
    expect(setFieldsValue).toHaveBeenCalledTimes(1);
    expect(setFieldsValue).toHaveBeenCalledWith({
      keyword: 'E001',
      ip: '1.2.3.4',
      entity: 'Auth',
      status: 'FAILURE',
      requestId: 'req-init-1',
    });
    expect(order.slice(0, 2)).toEqual(['reset', 'setFields']);
    expect(onConsume).not.toHaveBeenCalled();
    expect(getSegmented(harness).value).toBe('auth');

    await new Promise((resolve) => setTimeout(resolve, 120));
    await harness.flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onConsume).toHaveBeenCalledTimes(1);
    expect(order.indexOf('reload')).toBeGreaterThan(-1);
    expect(order.indexOf('reload')).toBeLessThan(order.indexOf('consume'));

    // 父组件 consume 后把 initialFilter 清成 undefined，effect 不应再清表单
    await harness.updateProps({ initialFilter: undefined, onConsumeInitialFilter: onConsume });
    await harness.updateProps({ initialFilter: {}, onConsumeInitialFilter: onConsume });
    expect(resetFields).toHaveBeenCalledTimes(1);
    expect(setFieldsValue).toHaveBeenCalledTimes(1);

    // reload reject 也不产生未处理拒绝，且 consume 一定执行避免 pendingFilter 卡死
    reload.mockImplementationOnce(() => Promise.reject(new Error('reload failed')));
    await harness.updateProps({
      initialFilter: { keyword: 'second' },
      onConsumeInitialFilter: onConsume,
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await harness.flush();
    expect(onConsume).toHaveBeenCalledTimes(2);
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
    navState.search = 'tab=logs&preset=failure&keyword=HT1';
    const { outer, inner } = await mountContainer();

    const items0 = getTabsProps(inner).items;
    const logsChild0 = items0[0]!.children;
    expect(logsChild0.props.initialFilter).toEqual({
      preset: 'failure',
      keyword: 'HT1',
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
