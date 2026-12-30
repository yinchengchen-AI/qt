import { createElement, isValidElement, type Key, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import dayjs from 'dayjs';
import Link from 'next/link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProTable } from '@ant-design/pro-components';
import {
  Alert,
  App as AntdApp,
  Button,
  DatePicker,
  Input,
  Popconfirm,
  Select,
  Tag,
} from 'antd';
import { StatusTag } from '@/components/ui/status-tag';
import { HookHarness, findByType } from '@/tests/helpers/hook-harness';

vi.mock('@ant-design/pro-components', () => ({
  ProTable: () => null,
  ProCard: () => null,
  ProDescriptions: () => null,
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

const sessionState = vi.hoisted(() => ({
  roleCode: 'SALES',
  permissions: [{ resource: 'SYSTEM_DATA', actions: ['READ'] }] as Array<{
    resource: string;
    actions: string[];
  }>,
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'user-self',
        name: '测试用户',
        employeeNo: 'U001',
        roleCode: sessionState.roleCode,
        permissions: sessionState.permissions,
      },
    },
    status: 'authenticated',
  }),
}));

type PanelsModule = typeof import('@/app/(app)/admin/trash/_components/MessageAdminPanels');
type HelpersModule = typeof import('@/app/(app)/admin/trash/_components/message-admin-helpers');

async function loadPanels(): Promise<PanelsModule> {
  let mod: PanelsModule | null = null;
  try {
    mod = await import('@/app/(app)/admin/trash/_components/MessageAdminPanels');
  } catch {
    mod = null;
  }
  expect(mod, 'MessageAdminPanels.tsx 应存在并导出两个面板').not.toBeNull();
  return mod as PanelsModule;
}

async function loadHelpers(): Promise<HelpersModule> {
  let mod: HelpersModule | null = null;
  try {
    mod = await import('@/app/(app)/admin/trash/_components/message-admin-helpers');
  } catch {
    mod = null;
  }
  expect(mod, 'message-admin-helpers.ts 应存在').not.toBeNull();
  return mod as HelpersModule;
}

type MessageRecord = Record<string, unknown> & { id: string };

type ColumnLike = {
  title?: ReactNode;
  key?: string;
  dataIndex?: string;
  render?: (value: unknown, record: MessageRecord, index: number) => ReactNode;
};

type TablePropsLike = {
  rowKey?: string;
  search?: boolean;
  params?: Record<string, unknown>;
  columns?: ColumnLike[];
  rowSelection?: {
    selectedRowKeys?: Key[];
    onChange?: (keys: Key[]) => void;
  };
  request?: (
    params: Record<string, unknown>,
  ) => Promise<{ data?: MessageRecord[]; total?: number; success?: boolean }>;
  scroll?: { x?: string | number };
  actionRef?: { current?: { reload?: () => void } | null };
};

type ButtonPropsLike = {
  children?: ReactNode;
  danger?: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick?: () => unknown;
};

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function normalizeText(node: unknown): string {
  return textOf(node).replace(/\s+/g, ' ').trim();
}

function findButton(node: unknown, label: string): ButtonPropsLike {
  const matches = findByType(node, Button).filter(
    (el) => normalizeText(el.props.children) === label,
  );
  expect(matches, `应找到唯一按钮「${label}」`).toHaveLength(1);
  return matches[0]!.props as unknown as ButtonPropsLike;
}

function hasButton(node: unknown, label: string): boolean {
  return findByType(node, Button).some(
    (el) => normalizeText(el.props.children) === label,
  );
}

function popconfirmFor(node: unknown, buttonLabel: string) {
  const matches = findByType(node, Popconfirm).filter((el) =>
    textOf(el.props.children).includes(buttonLabel),
  );
  expect(matches, `按钮「${buttonLabel}」应由 Popconfirm 包裹`).toHaveLength(1);
  return matches[0]!.props as unknown as {
    title?: ReactNode;
    description?: ReactNode;
    onConfirm?: () => void | Promise<unknown>;
  };
}

function apiResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as unknown as Response;
}

const USERS = [
  { id: 'u-1', employeeNo: 'E001', name: '张三' },
  { id: 'u-2', employeeNo: 'E002', name: '李四' },
];

const RULES = {
  archiveAfterReadDays: 90,
  purgeDeletedAfterDays: 30,
  purgeNext7DaysCount: 6,
  overduePurgeCount: 4,
  archivePendingEstimate: 12,
};

function makeArchiveRow(overrides: Partial<Record<string, unknown>> = {}): MessageRecord {
  return {
    id: 'arc-1',
    receiverUserId: 'u-1',
    type: 'CONTRACT_EXPIRING',
    title: '合同即将到期',
    content: '请跟进客户续约事宜',
    link: { kind: 'contract', id: 'ct-9' },
    readAt: '2026-09-01T08:00:00.000Z',
    createdAt: '2026-06-01T08:00:00.000Z',
    archivedAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

function makeRecycleRow(overrides: Partial<Record<string, unknown>> = {}): MessageRecord {
  return {
    id: 'rec-1',
    receiverUserId: 'u-1',
    type: 'CONTRACT_RENEWAL_REMIND',
    title: '续签提醒',
    content: '合同将在 30 天后到期',
    link: { kind: 'customer', id: 'cust-1' },
    readAt: null,
    createdAt: '2026-12-01T08:00:00.000Z',
    deletedAt: '2026-12-20T08:30:00.000Z',
    ...overrides,
  };
}

function makeJobRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 'jr-1',
    jobName: 'message-archive',
    batchId: null,
    triggerType: 'MANUAL',
    triggeredById: 'user-self',
    status: 'SUCCESS',
    startedAt: '2026-12-29T08:00:00.000Z',
    finishedAt: '2026-12-29T08:00:01.000Z',
    durationMs: 1000,
    scanned: 10,
    created: 0,
    updated: 4,
    summary: null,
    errorMessage: null,
    ...overrides,
  };
}

type FetchPlan = {
  listResults?: Array<unknown | Error>;
  actionResults?: Array<unknown | Error>;
  maintenanceResults?: Array<unknown | Error>;
  usersPayload?: unknown;
};

function installFetch(plan: FetchPlan = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  let rulesGetCount = 0;
  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, ...(body !== undefined ? { body } : {}) });

      if (url === '/api/admin/messages-archive/users') {
        return apiResponse(
          plan.usersPayload ?? { code: 0, message: 'ok', data: { list: USERS } },
        );
      }
      if (url === '/api/admin/trash/retention-rules') {
        rulesGetCount += 1;
        return apiResponse({ code: 0, message: 'ok', data: RULES });
      }
      if (url.startsWith('/api/admin/messages-archive?')) {
        const next = plan.listResults?.shift();
        if (next instanceof Error) throw next;
        const mode =
          new URL(url, 'http://localhost').searchParams.get('mode') ?? 'archive';
        return apiResponse(
          next ?? {
            code: 0,
            message: 'ok',
            data: { list: [], total: 0, page: 1, pageSize: 20, mode },
          },
        );
      }
      if (url === '/api/admin/trash/run-maintenance') {
        const next = plan.maintenanceResults?.shift();
        if (next instanceof Error) throw next;
        return apiResponse(
          next ?? {
            code: 0,
            message: 'ok',
            data: { jobRun: makeJobRun(), skipped: false, reason: null },
          },
        );
      }
      if (url.startsWith('/api/admin/messages-archive/')) {
        const next = plan.actionResults?.shift();
        if (next instanceof Error) throw next;
        if (next !== undefined) return apiResponse(next);
        if (url.endsWith('/restore') && !url.endsWith('/batch')) {
          return apiResponse({
            code: 0,
            message: 'ok',
            data: { restored: true, newId: 'new-message-id' },
          });
        }
        const ids = (body as { ids?: string[] } | undefined)?.ids ?? [];
        return apiResponse({ code: 0, message: 'ok', data: { affected: ids.length } });
      }
      throw new Error(`未预期的请求：${method} ${url}`);
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock, getRulesGetCount: () => rulesGetCount };
}

function mountPanel(Component: () => unknown) {
  const messageMock = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  };
  const modalMock = { confirm: vi.fn(), error: vi.fn() };
  const contexts = new Map<unknown, unknown>([
    [
      'app-context',
      { message: messageMock, modal: modalMock, notification: {} },
    ],
  ]);
  const wrapperElement = Component();
  if (!isValidElement<Record<string, unknown>>(wrapperElement)) {
    throw new Error('面板包装组件应返回 MessagePanel 元素');
  }
  const InnerComponent = wrapperElement.type as (
    props: Record<string, unknown>,
  ) => unknown;
  const harness = new HookHarness<Record<string, never>>(
    () => InnerComponent(wrapperElement.props),
    {},
    { contexts },
  );
  return { harness, messageMock, modalMock };
}

function getTableProps(harness: HookHarness<Record<string, never>>): TablePropsLike {
  const tables = findByType(harness.tree, ProTable);
  expect(tables).toHaveLength(1);
  return tables[0]!.props as unknown as TablePropsLike;
}

function attachReloadSpy(harness: HookHarness<Record<string, never>>) {
  const tableEl = findByType(harness.tree, ProTable)[0]!;
  const actionRef = tableEl.props.actionRef as
    | { current?: { reload?: () => void } | null }
    | undefined;
  expect(actionRef).toBeDefined();
  const reload = vi.fn();
  actionRef!.current = { reload };
  return reload;
}

function getActionColumn(props: TablePropsLike): ColumnLike | undefined {
  return props.columns?.find((col) => col.title === '操作');
}

function renderRowActions(
  props: TablePropsLike,
  row: MessageRecord,
): ReactNode {
  const col = getActionColumn(props);
  if (!col?.render) return null;
  return col.render(null, row, 0);
}

function renderWithoutAntdWarnings(node: ReactNode): string {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const html = renderToStaticMarkup(createElement(AntdApp, null, node));
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    return html;
  } finally {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  }
}

describe('消息面板纯逻辑：查询、权限、用户响应、维护结果与预计清除时间', () => {
  it('查询 URL 省略所有空筛选，month 空串或 recycle 模式绝不拼入，types 传逗号分隔', async () => {
    const h = await loadHelpers();
    const emptyUrl = new URL(
      h.buildMessageListUrl({
        mode: 'archive',
        page: 2,
        pageSize: 50,
        month: '',
        types: [],
        q: '   ',
        receiverUserId: '',
      }),
      'http://localhost',
    );
    expect(emptyUrl.pathname).toBe('/api/admin/messages-archive');
    expect(Object.fromEntries(emptyUrl.searchParams.entries())).toEqual({
      page: '2',
      pageSize: '50',
      mode: 'archive',
    });

    const fullUrl = new URL(
      h.buildMessageListUrl({
        mode: 'archive',
        page: 3,
        pageSize: 20,
        month: '2026-05',
        types: ['CONTRACT_EXPIRING', 'PAYMENT_RECEIVED'],
        q: '  续约 提醒  ',
        receiverUserId: 'u-1',
      }),
      'http://localhost',
    );
    expect(Object.fromEntries(fullUrl.searchParams.entries())).toEqual({
      page: '3',
      pageSize: '20',
      mode: 'archive',
      receiverUserId: 'u-1',
      month: '2026-05',
      types: 'CONTRACT_EXPIRING,PAYMENT_RECEIVED',
      q: '续约 提醒',
    });

    const recycleUrl = new URL(
      h.buildMessageListUrl({ mode: 'recycle', month: '2026-05', types: '  ,  ' }),
      'http://localhost',
    );
    expect(recycleUrl.searchParams.get('month')).toBeNull();
    expect(recycleUrl.searchParams.get('types')).toBeNull();
    expect(recycleUrl.searchParams.get('pageSize')).toBe('20');
  });

  it('权限矩阵精确区分 SYSTEM_DATA READ/UPDATE/DELETE 与 SYSTEM_CONFIG READ+UPDATE', async () => {
    const h = await loadHelpers();
    const readOnly = [{ resource: 'SYSTEM_DATA', actions: ['READ'] }];
    expect(h.getMessagePanelCapabilities(readOnly, 'archive')).toEqual({
      canRead: true,
      canUpdate: false,
      canDelete: false,
      canAdjustRetention: false,
      showRowSelection: false,
      showActionColumn: false,
    });
    expect(h.getMessagePanelCapabilities(readOnly, 'recycle').showRowSelection).toBe(false);

    const readDelete = [
      { resource: 'SYSTEM_DATA', actions: ['READ', 'DELETE'] },
    ];
    expect(h.getMessagePanelCapabilities(readDelete, 'recycle')).toMatchObject({
      canUpdate: false,
      canDelete: true,
      showRowSelection: true,
      showActionColumn: true,
    });
    expect(h.getMessagePanelCapabilities(readDelete, 'archive')).toMatchObject({
      canDelete: true,
      showRowSelection: false,
      showActionColumn: false,
    });

    expect(
      h.getMessagePanelCapabilities(
        [
          { resource: 'SYSTEM_DATA', actions: ['READ'] },
          { resource: 'SYSTEM_CONFIG', actions: ['UPDATE'] },
        ],
        'archive',
      ).canAdjustRetention,
    ).toBe(false);
    expect(
      h.getMessagePanelCapabilities(
        [
          { resource: 'SYSTEM_DATA', actions: ['READ'] },
          { resource: 'SYSTEM_CONFIG', actions: ['READ'] },
        ],
        'archive',
      ).canAdjustRetention,
    ).toBe(false);
    expect(
      h.getMessagePanelCapabilities(
        [
          { resource: 'SYSTEM_DATA', actions: ['READ'] },
          { resource: 'SYSTEM_CONFIG', actions: ['READ', 'UPDATE'] },
        ],
        'archive',
      ),
    ).toMatchObject({ canUpdate: false, canAdjustRetention: true, showRowSelection: false });
  });

  it('users 响应从 data.list 读取并兼容防御数组，其它形状归一为空数组', async () => {
    const h = await loadHelpers();
    expect(h.normalizeUsersPayload({ list: USERS })).toEqual(USERS);
    expect(h.normalizeUsersPayload(USERS)).toEqual(USERS);
    expect(h.normalizeUsersPayload(null)).toEqual([]);
    expect(h.normalizeUsersPayload({ list: 'bad' })).toEqual([]);
  });

  it('维护结果优先处理 skipped/jobRun=null，再区分 SUCCESS/PARTIAL/FAILED 与接口错误', async () => {
    const h = await loadHelpers();
    expect(
      h.getMaintenanceNotice('message-archive', {
        code: 403,
        message: '无权限执行',
      }),
    ).toEqual({ type: 'error', text: '无权限执行' });
    expect(
      h.getMaintenanceNotice('message-archive', {
        code: 0,
        data: { skipped: true, jobRun: makeJobRun(), reason: '已有任务运行中' },
      }),
    ).toEqual({ type: 'info', text: '本次未执行：已有任务运行中' });
    expect(
      h.getMaintenanceNotice('message-archive', {
        code: 0,
        data: { skipped: false, jobRun: null, reason: null },
      }),
    ).toEqual({ type: 'info', text: '本次未执行：已有同名任务正在运行' });
    expect(
      h.getMaintenanceNotice('message-archive', {
        code: 0,
        data: { skipped: false, jobRun: makeJobRun({ created: 7, updated: 0 }), reason: null },
      }),
    ).toEqual({ type: 'success', text: '归档完成，本次归档 7 条' });
    expect(
      h.getMaintenanceNotice('message-archive', {
        code: 0,
        data: {
          skipped: false,
          jobRun: makeJobRun({ status: 'SUCCESS', created: undefined, updated: 99 }),
          reason: null,
        },
      }),
    ).toEqual({ type: 'success', text: '归档完成，本次归档 0 条' });
    expect(
      h.getMaintenanceNotice('message-recycle-purge', {
        code: 0,
        data: {
          skipped: false,
          jobRun: makeJobRun({ status: 'SUCCESS', updated: undefined }),
          reason: null,
        },
      }),
    ).toEqual({ type: 'success', text: '清理完成，本次清除 0 条' });
    expect(
      h.getMaintenanceNotice('message-recycle-purge', {
        code: 0,
        data: {
          skipped: false,
          jobRun: makeJobRun({ status: 'PARTIAL', errorMessage: '3 条失败' }),
        },
      }),
    ).toEqual({ type: 'warning', text: '任务部分完成：3 条失败' });
    expect(
      h.getMaintenanceNotice('message-recycle-purge', {
        code: 0,
        data: { skipped: false, jobRun: makeJobRun({ status: 'FAILED', errorMessage: '超时' }) },
      }),
    ).toEqual({ type: 'error', text: '超时' });
    expect(
      h.getMaintenanceNotice('message-recycle-purge', {
        code: 0,
        data: { skipped: false, jobRun: makeJobRun({ status: 'FAILED', errorMessage: null }) },
      }),
    ).toEqual({ type: 'error', text: '任务执行失败' });
  });

  it('预计清除日期按保留天数顺延，距今不超过 3 天标记即将清除', async () => {
    const h = await loadHelpers();
    const now = new Date('2026-12-29T12:00:00');
    expect(h.getRecycleExpiry('2026-12-01T00:00:00', 31, now)).toEqual({
      dateText: '2027-01-01',
      expiringSoon: true,
    });
    expect(h.getRecycleExpiry('2026-12-03T00:00:00', 31, now)).toEqual({
      dateText: '2027-01-03',
      expiringSoon: false,
    });
    expect(h.getRecycleExpiry('not-a-date', 30, now)).toEqual({
      dateText: '—',
      expiringSoon: false,
    });
  });
});

describe('MessageAdminPanels 组件行为与权限显隐', () => {
  beforeEach(() => {
    sessionState.roleCode = 'SALES';
    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ'] }];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('读取 data.list 填用户下拉；month 默认空；request 只读入参 params 且失败返回 success=false', async () => {
    const mod = await loadPanels();
    const plan = installFetch({
      listResults: [
        {
          code: 500,
          message: '查询失败：数据库忙',
          data: { list: [], total: 0, page: 1, pageSize: 20, mode: 'archive' },
        },
        new Error('network down'),
      ],
    });
    const { harness, messageMock } = mountPanel(mod.MessageArchivePanel);
    await harness.flush();

    const selects = findByType(harness.tree, Select).map(
      (el) => el.props as unknown as {
        'aria-label'?: string;
        placeholder?: string;
        options?: Array<{ value: string; label: string }>;
        value?: unknown;
        onChange?: (value: unknown) => void;
      },
    );
    const receiverSelect = selects.find((s) => s['aria-label'] === '接收人筛选');
    const typeSelect = selects.find((s) => s['aria-label'] === '消息类型筛选');
    expect(receiverSelect?.options).toEqual([
      { value: 'u-1', label: '张三 (E001)' },
      { value: 'u-2', label: '李四 (E002)' },
    ]);
    expect(typeSelect?.options?.length).toBeGreaterThan(0);

    const monthPickers = findByType(harness.tree, DatePicker.MonthPicker);
    expect(monthPickers).toHaveLength(1);
    const monthProps = monthPickers[0]!.props as unknown as {
      value: unknown;
      onChange: (d: dayjs.Dayjs | null, dateString: string | string[]) => void;
    };
    expect(monthProps.value).toBeNull();

    const initialTable = getTableProps(harness);
    expect(initialTable.params).toMatchObject({ mode: 'archive', month: '', q: '' });
    expect(initialTable.request).toBeTypeOf('function');
    expect(initialTable.scroll?.x).toBe('max-content');
    const capturedInitialRequest = initialTable.request!;

    const initialResult = await capturedInitialRequest({
      current: 2,
      pageSize: 50,
      ...initialTable.params,
    });
    expect(initialResult).toEqual({ data: [], total: 0, success: false });
    expect(messageMock.error).toHaveBeenCalledWith('查询失败：数据库忙');

    const firstTypeValue = typeSelect!.options![0]!.value;
    receiverSelect!.onChange!('u-1');
    monthProps.onChange(dayjs('2026-03-10'), '2026-03');
    typeSelect!.onChange!([firstTypeValue]);
    const searchProps = findByType(harness.tree, Input.Search)[0]!.props as unknown as {
      onSearch: (value: string) => void;
    };
    searchProps.onSearch('  到期提醒  ');
    await harness.flush();

    const changedTable = getTableProps(harness);
    expect(changedTable.params).not.toBe(initialTable.params);
    await expect(
      capturedInitialRequest({
        current: 3,
        pageSize: 50,
        ...changedTable.params,
      }),
    ).resolves.toEqual({ data: [], total: 0, success: false });
    expect(messageMock.error).toHaveBeenCalledTimes(2);

    const requestedUrls = plan.calls
      .map((c) => c.url)
      .filter((u) => u.startsWith('/api/admin/messages-archive?'));
    expect(requestedUrls).toHaveLength(2);
    const filteredUrl = new URL(requestedUrls[1]!, 'http://localhost');
    expect(Object.fromEntries(filteredUrl.searchParams.entries())).toEqual({
      page: '3',
      pageSize: '50',
      mode: 'archive',
      receiverUserId: 'u-1',
      month: '2026-03',
      types: firstTypeValue,
      q: '到期提醒',
    });

    const latestMonthProps = findByType(harness.tree, DatePicker.MonthPicker)[0]!
      .props as unknown as {
      onChange: (d: dayjs.Dayjs | null, dateString: string | string[]) => void;
    };
    latestMonthProps.onChange(null, '');
    findByType(harness.tree, Select)
      .map((el) => el.props as unknown as { 'aria-label'?: string; onChange?: (v: unknown) => void })
      .find((s) => s['aria-label'] === '消息类型筛选')!
      .onChange!([]);
    findByType(harness.tree, Select)
      .map((el) => el.props as unknown as { 'aria-label'?: string; onChange?: (v: unknown) => void })
      .find((s) => s['aria-label'] === '接收人筛选')!
      .onChange!(undefined);
    (
      findByType(harness.tree, Input.Search)[0]!.props as unknown as {
        onSearch: (value: string) => void;
      }
    ).onSearch('   ');
    await harness.flush();

    const clearedTable = getTableProps(harness);
    await expect(
      clearedTable.request!({
        current: 1,
        pageSize: 20,
        ...clearedTable.params,
      }),
    ).resolves.toEqual({ data: [], total: 0, success: true });
    const lastUrl = plan.calls.filter((c) => c.url.startsWith('/api/admin/messages-archive?')).at(-1)!.url;
    const lastSearch = new URL(lastUrl, 'http://localhost').searchParams;
    for (const key of ['month', 'types', 'q', 'receiverUserId']) {
      expect(lastSearch.has(key)).toBe(false);
    }
    harness.unmount();
  });

  it('archive/recycle 各权限组合只显示可执行按钮、行选择与保留天数链接', async () => {
    const mod = await loadPanels();
    installFetch();

    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ'] }];
    const readArchive = mountPanel(mod.MessageArchivePanel);
    await readArchive.harness.flush();
    expect(getTableProps(readArchive.harness).rowSelection).toBeUndefined();
    expect(getActionColumn(getTableProps(readArchive.harness))).toBeUndefined();
    expect(hasButton(readArchive.harness.tree, '立即执行归档')).toBe(false);
    expect(findByType(readArchive.harness.tree, Link)).toHaveLength(0);
    readArchive.harness.unmount();

    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ', 'DELETE'] }];
    const deleteOnlyRecycle = mountPanel(mod.MessageRecyclePanel);
    await deleteOnlyRecycle.harness.flush();
    let table = getTableProps(deleteOnlyRecycle.harness);
    expect(table.rowSelection).toBeDefined();
    expect(hasButton(deleteOnlyRecycle.harness.tree, '立即清理超期消息')).toBe(false);
    const deleteOnlyActions = renderRowActions(table, makeRecycleRow());
    expect(hasButton(deleteOnlyActions, '彻底删除')).toBe(true);
    expect(hasButton(deleteOnlyActions, '恢复')).toBe(false);
    table.rowSelection!.onChange!(['rec-1']);
    await deleteOnlyRecycle.harness.flush();
    expect(hasButton(deleteOnlyRecycle.harness.tree, '批量彻底删除 (1)')).toBe(true);
    expect(hasButton(deleteOnlyRecycle.harness.tree, '批量恢复 (1)')).toBe(false);
    deleteOnlyRecycle.harness.unmount();

    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] }];
    const updateOnlyRecycle = mountPanel(mod.MessageRecyclePanel);
    await updateOnlyRecycle.harness.flush();
    table = getTableProps(updateOnlyRecycle.harness);
    expect(table.rowSelection).toBeDefined();
    expect(hasButton(updateOnlyRecycle.harness.tree, '立即清理超期消息')).toBe(true);
    const updateOnlyActions = renderRowActions(table, makeRecycleRow());
    expect(hasButton(updateOnlyActions, '恢复')).toBe(true);
    expect(hasButton(updateOnlyActions, '彻底删除')).toBe(false);
    table.rowSelection!.onChange!(['rec-1']);
    await updateOnlyRecycle.harness.flush();
    expect(hasButton(updateOnlyRecycle.harness.tree, '批量恢复 (1)')).toBe(true);
    expect(hasButton(updateOnlyRecycle.harness.tree, '批量彻底删除 (1)')).toBe(false);
    expect(findByType(updateOnlyRecycle.harness.tree, Link)).toHaveLength(0);
    updateOnlyRecycle.harness.unmount();

    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['DELETE', 'UPDATE'] }];
    const noReadPanel = mountPanel(mod.MessageRecyclePanel);
    await noReadPanel.harness.flush();
    expect(findByType(noReadPanel.harness.tree, ProTable)).toHaveLength(0);
    noReadPanel.harness.unmount();

    sessionState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ'] },
      { resource: 'SYSTEM_CONFIG', actions: ['UPDATE'] },
    ];
    const configUpdateOnly = mountPanel(mod.MessageArchivePanel);
    await configUpdateOnly.harness.flush();
    expect(findByType(configUpdateOnly.harness.tree, Link)).toHaveLength(0);
    configUpdateOnly.harness.unmount();

    sessionState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ'] },
      { resource: 'SYSTEM_CONFIG', actions: ['READ', 'UPDATE'] },
    ];
    const configReadUpdate = mountPanel(mod.MessageArchivePanel);
    await configReadUpdate.harness.flush();
    const links = findByType(configReadUpdate.harness.tree, Link);
    expect(links).toHaveLength(1);
    expect(links[0]!.props.href).toBe('/admin/dictionaries?tab=params');
    expect(textOf(links[0]!.props.children)).toBe('调整保留天数');
    configReadUpdate.harness.unmount();
  });

  it('列展示类型、接收人、粗体标题/内容、关联链接、时间与预计清除橙 Tag 且无 antd 告警', async () => {
    const mod = await loadPanels();
    installFetch();

    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ'] }];
    const archive = mountPanel(mod.MessageArchivePanel);
    await archive.harness.flush();
    const archiveTable = getTableProps(archive.harness);
    const archiveRow = makeArchiveRow();
    const archiveUnknownReceiver = makeArchiveRow({ id: 'arc-2', receiverUserId: 'u-missing' });
    const archiveCells = archiveTable.columns!.flatMap((col, i) => [
      createElement(
        'div',
        { key: `${col.key ?? col.dataIndex ?? i}-1` },
        col.render?.(null, archiveRow, 0),
      ),
      createElement(
        'div',
        { key: `${col.key ?? col.dataIndex ?? i}-2` },
        col.render?.(null, archiveUnknownReceiver, 1),
      ),
    ]);
    const alertNodes = findByType(archive.harness.tree, 'div');
    expect(alertNodes.length).toBeGreaterThan(0);
    const archiveAlerts = findByType(archive.harness.tree, Alert);
    expect(archiveAlerts.length).toBe(1);
    expect(archiveAlerts[0]!.props.title).toBe(
      '已读满 90 天自动归档 · 当前符合归档条件待处理 12 条',
    );
    expect(archiveAlerts[0]!.props.message).toBeUndefined();
    const archiveHtml = renderWithoutAntdWarnings(
      createElement('div', null, archiveAlerts[0], archiveCells),
    );
    expect(archiveHtml).toContain('张三 (E001)');
    expect(archiveHtml).toContain('u-missing');
    expect(archiveHtml).toContain('合同即将到期');
    expect(archiveHtml).toContain('请跟进客户续约事宜');
    expect(archiveHtml).toContain('查看关联业务');
    expect(archiveHtml).toContain('/contracts/ct-9');
    expect(findByType(archiveCells, StatusTag).length).toBeGreaterThan(0);
    archive.harness.unmount();

    sessionState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ'] }];
    const recycle = mountPanel(mod.MessageRecyclePanel);
    await recycle.harness.flush();
    const recycleAlerts = findByType(recycle.harness.tree, Alert);
    expect(recycleAlerts[0]!.props.title).toBe(
      '软删满 30 天自动清除 · 未来 7 天将清除 6 条 · 已超期待清理 4 条',
    );
    const soonDeletedAt = dayjs().subtract(28, 'day').toISOString();
    const laterDeletedAt = dayjs().subtract(20, 'day').toISOString();
    const soonRow = makeRecycleRow({ id: 'rec-soon', deletedAt: soonDeletedAt });
    const laterRow = makeRecycleRow({ id: 'rec-later', deletedAt: laterDeletedAt });
    const recycleTable = getTableProps(recycle.harness);
    const expectedSoonDate = dayjs(soonDeletedAt).add(30, 'day').format('YYYY-MM-DD');
    const recycleCells = recycleTable.columns!.map((col, i) =>
      createElement('div', { key: `${col.key ?? col.dataIndex ?? i}` }, col.render?.(null, soonRow, 0), col.render?.(null, laterRow, 1)),
    );
    const actionSoon = renderRowActions(recycleTable, soonRow);
    expect(hasButton(actionSoon, '恢复')).toBe(false);
    const recycleHtml = renderWithoutAntdWarnings(
      createElement('div', null, recycleAlerts[0], recycleCells),
    );
    expect(recycleHtml).toContain(expectedSoonDate);
    expect(recycleHtml).toContain('即将清除');
    const urgencyTags = findByType(recycleCells, Tag).filter(
      (el) => textOf(el.props.children) === '即将清除',
    );
    expect(urgencyTags).toHaveLength(1);
    expect(urgencyTags[0]!.props.color).toBe('orange');
    expect(textOf(renderRowActions(recycleTable, laterRow))).toBe('');
    recycle.harness.unmount();
  });

  it('单条移回、批量移回、回收恢复与单条/批量彻底删除发送精确载荷并刷新规则与表格', async () => {
    const mod = await loadPanels();
    const plan = installFetch();
    sessionState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] },
    ];

    const archive = mountPanel(mod.MessageArchivePanel);
    await archive.harness.flush();
    const reloadArchive = attachReloadSpy(archive.harness);
    const initialRulesGets = plan.getRulesGetCount();
    let table = getTableProps(archive.harness);

    const singleArchiveActions = renderRowActions(table, makeArchiveRow({ id: 'arc-9' }));
    const singleMovePop = popconfirmFor(singleArchiveActions, '移回收件箱');
    await singleMovePop.onConfirm?.();
    await archive.harness.flush();

    table = getTableProps(archive.harness);
    table.rowSelection!.onChange!(['arc-1', 'arc-2']);
    await archive.harness.flush();
    findButton(archive.harness.tree, '批量移回 (2)').onClick?.();
    await archive.harness.flush();

    const archivePosts = plan.calls.filter((c) => c.method === 'POST');
    expect(archivePosts[0]).toMatchObject({
      url: '/api/admin/messages-archive/arc-9/restore',
      body: { mode: 'archive' },
    });
    expect(archivePosts[1]).toMatchObject({
      url: '/api/admin/messages-archive/batch',
      body: { ids: ['arc-1', 'arc-2'], mode: 'archive', action: 'restore' },
    });
    expect(archivePosts.some((c) => (c.body as { action?: string })?.action === 'purge')).toBe(false);
    expect(reloadArchive).toHaveBeenCalledTimes(2);
    expect(plan.getRulesGetCount()).toBe(initialRulesGets + 2);
    expect(getTableProps(archive.harness).rowSelection!.selectedRowKeys).toEqual([]);
    archive.harness.unmount();

    plan.calls.length = 0;
    sessionState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE', 'DELETE'] },
    ];
    const recycle = mountPanel(mod.MessageRecyclePanel);
    await recycle.harness.flush();
    const reloadRecycle = attachReloadSpy(recycle.harness);
    table = getTableProps(recycle.harness);

    const singleActions = renderRowActions(table, makeRecycleRow({ id: 'rec-7' }));
    await popconfirmFor(singleActions, '恢复').onConfirm?.();
    await recycle.harness.flush();

    const purgeActions = renderRowActions(table, makeRecycleRow({ id: 'rec-8' }));
    const purgePop = popconfirmFor(purgeActions, '彻底删除');
    expect(normalizeText(purgePop.title)).toContain('不受保留天数限制');
    expect(normalizeText(purgePop.title)).toContain('不可恢复');
    expect(findButton(purgeActions, '彻底删除').danger).toBe(true);
    await purgePop.onConfirm?.();
    await recycle.harness.flush();

    table = getTableProps(recycle.harness);
    table.rowSelection!.onChange!(['rec-10', 'rec-11']);
    await recycle.harness.flush();
    const batchPurgePop = popconfirmFor(recycle.harness.tree, '批量彻底删除 (2)');
    expect(batchPurgePop.title).toBe(
      '立即永久删除所选消息（不受保留天数限制，不可恢复）',
    );
    await batchPurgePop.onConfirm?.();
    await recycle.harness.flush();

    const recyclePosts = plan.calls.filter((c) => c.method === 'POST');
    expect(recyclePosts.map((c) => c.body)).toEqual([
      { ids: ['rec-7'], mode: 'recycle', action: 'restore' },
      { ids: ['rec-8'], mode: 'recycle', action: 'purge' },
      { ids: ['rec-10', 'rec-11'], mode: 'recycle', action: 'purge' },
    ]);
    expect(recyclePosts.every((c) => c.url === '/api/admin/messages-archive/batch')).toBe(true);
    expect(reloadRecycle).toHaveBeenCalledTimes(3);
    expect(getTableProps(recycle.harness).rowSelection!.selectedRowKeys).toEqual([]);
    recycle.harness.unmount();
  });

  it('恢复/删除业务失败与网络 reject 均被捕获、提示并复位 busy，不产生 unhandledRejection', async () => {
    const mod = await loadPanels();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const plan = installFetch({
        actionResults: [
          { code: 403, message: '没有删除权限' },
          new Error('socket closed'),
        ],
      });
      sessionState.permissions = [
        { resource: 'SYSTEM_DATA', actions: ['READ', 'DELETE'] },
      ];
      const { harness, messageMock } = mountPanel(mod.MessageRecyclePanel);
      await harness.flush();
      const reload = attachReloadSpy(harness);

      await popconfirmFor(
        renderRowActions(getTableProps(harness), makeRecycleRow({ id: 'r1' })),
        '彻底删除',
      ).onConfirm?.();
      await harness.flush();
      await popconfirmFor(
        renderRowActions(getTableProps(harness), makeRecycleRow({ id: 'r2' })),
        '彻底删除',
      ).onConfirm?.();
      await harness.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(messageMock.error).toHaveBeenCalledWith('没有删除权限');
      expect(messageMock.error).toHaveBeenCalledTimes(2);
      expect(reload).not.toHaveBeenCalled();
      const retryPurgeButton = findButton(
        renderRowActions(getTableProps(harness), makeRecycleRow({ id: 'r3' })),
        '彻底删除',
      );
      expect(retryPurgeButton.loading).toBeFalsy();
      expect(retryPurgeButton.disabled).toBeFalsy();
      expect(plan.calls.filter((c) => c.method === 'POST')).toHaveLength(2);
      expect(unhandled).toEqual([]);
      harness.unmount();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('维护按钮走 run-maintenance：归档六种响应与回收超期确认均处理并在 finally 刷新', async () => {
    const mod = await loadPanels();
    const archivePlan = installFetch({
      maintenanceResults: [
        { code: 0, data: { jobRun: makeJobRun({ created: 5, updated: 0 }), skipped: false, reason: null } },
        { code: 0, data: { jobRun: null, skipped: true, reason: '已有同名任务运行中' } },
        { code: 0, data: { jobRun: null, skipped: false, reason: null } },
        {
          code: 0,
          data: { jobRun: makeJobRun({ status: 'PARTIAL', errorMessage: '部分归档失败' }), skipped: false },
        },
        {
          code: 0,
          data: { jobRun: makeJobRun({ status: 'FAILED', errorMessage: '任务异常终止' }), skipped: false },
        },
        { code: 500, message: '服务内部错误' },
        new Error('network timeout'),
      ],
    });
    sessionState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] },
    ];
    const { harness: archiveHarness, messageMock: archiveMsg } = mountPanel(
      mod.MessageArchivePanel,
    );
    await archiveHarness.flush();
    const reload = attachReloadSpy(archiveHarness);

    for (let i = 0; i < 7; i += 1) {
      findButton(archiveHarness.tree, '立即执行归档').onClick?.();
      await archiveHarness.flush();
      expect(findButton(archiveHarness.tree, '立即执行归档').loading).toBeFalsy();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(archiveMsg.success).toHaveBeenCalledWith('归档完成，本次归档 5 条');
    expect(archiveMsg.info).toHaveBeenCalledWith('本次未执行：已有同名任务运行中');
    expect(archiveMsg.info).toHaveBeenCalledWith(
      '本次未执行：已有同名任务正在运行',
    );
    expect(archiveMsg.warning).toHaveBeenCalledWith('任务部分完成：部分归档失败');
    expect(archiveMsg.error).toHaveBeenCalledWith('任务异常终止');
    expect(archiveMsg.error).toHaveBeenCalledWith('服务内部错误');
    expect(archiveMsg.error).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(7);
    expect(archivePlan.getRulesGetCount()).toBe(8);
    const maintenanceBodies = archivePlan.calls
      .filter((c) => c.url === '/api/admin/trash/run-maintenance')
      .map((c) => c.body);
    expect(maintenanceBodies).toEqual(
      Array.from({ length: 7 }, () => ({ task: 'message-archive' })),
    );
    archiveHarness.unmount();

    const recyclePlan = installFetch({
      maintenanceResults: [
        {
          code: 0,
          data: {
            jobRun: makeJobRun({ jobName: 'message-recycle-purge', updated: 3 }),
            skipped: false,
            reason: null,
          },
        },
      ],
    });
    const { harness: recycleHarness, messageMock: recycleMsg } = mountPanel(
      mod.MessageRecyclePanel,
    );
    await recycleHarness.flush();
    const recycleReload = attachReloadSpy(recycleHarness);
    const pop = popconfirmFor(
      recycleHarness.tree,
      '立即清理超期消息',
    );
    expect(`${textOf(pop.title)} ${textOf(pop.description)}`).toContain('超期');
    expect(`${textOf(pop.title)} ${textOf(pop.description)}`).not.toContain('不受保留天数限制');
    await pop.onConfirm?.();
    await recycleHarness.flush();

    expect(recyclePlan.calls.find((c) => c.method === 'POST')).toMatchObject({
      url: '/api/admin/trash/run-maintenance',
      body: { task: 'message-recycle-purge' },
    });
    expect(recycleMsg.success).toHaveBeenCalledWith('清理完成，本次清除 3 条');
    expect(recycleReload).toHaveBeenCalledTimes(1);
    expect(recyclePlan.getRulesGetCount()).toBe(2);
    recycleHarness.unmount();
  });

  it('表格 reload 返回 rejected Promise 时被消费并提示，仍刷新 rules 且不产生 unhandledRejection', async () => {
    const mod = await loadPanels();
    const plan = installFetch();
    sessionState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] },
    ];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { harness, messageMock } = mountPanel(mod.MessageArchivePanel);
      await harness.flush();
      const reload = vi.fn(() => Promise.reject(new Error('reload rejected')));
      const tableEl = findByType(harness.tree, ProTable)[0]!;
      const actionRef = tableEl.props.actionRef as {
        current?: { reload?: () => Promise<void> } | null;
      };
      actionRef.current = { reload };
      const initialRulesGets = plan.getRulesGetCount();

      getTableProps(harness).rowSelection!.onChange!(['arc-1']);
      await harness.flush();
      findButton(harness.tree, '批量移回 (1)').onClick?.();
      await harness.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));

      findButton(harness.tree, '立即执行归档').onClick?.();
      await harness.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));

      findButton(harness.tree, '刷新').onClick?.();
      await harness.flush();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(unhandled).toEqual([]);
      expect(reload).toHaveBeenCalledTimes(3);
      expect(plan.getRulesGetCount()).toBe(initialRulesGets + 3);
      expect(messageMock.error).toHaveBeenCalledTimes(3);
      expect(messageMock.error).toHaveBeenCalledWith('刷新列表失败，请稍后手动刷新');
      expect(findButton(harness.tree, '立即执行归档').loading).toBeFalsy();
      harness.unmount();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
