import { isValidElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Alert, DatePicker, Popconfirm, Statistic, Table, Tag, Tooltip } from 'antd';
import dayjs from 'dayjs';
import {
  SecurityAuditTab,
  type SecurityLogFilter,
} from '@/app/(app)/admin/operation-logs/_components/SecurityAuditTab';
import { RetentionTab } from '@/app/(app)/admin/operation-logs/_components/RetentionTab';
import { ConfigScopePanel } from '@/components/system/config-scope-panel';
import { downloadExcel } from '@/lib/client/excel-client';
import { formatDate } from '@/lib/shared/format';
import { HookHarness, findByType, findButtonByText } from '@/tests/helpers/hook-harness';

const sessionState = vi.hoisted(() => ({
  roleCode: 'ADMIN',
  permissions: [] as Array<{ resource: string; actions: string[] }>,
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'test-user-1',
        name: '测试用户',
        employeeNo: 'T001',
        roleCode: sessionState.roleCode,
        permissions: sessionState.permissions,
      },
    },
    status: 'authenticated',
  }),
}));

vi.mock('@/lib/client/excel-client', () => ({
  downloadExcel: vi.fn(),
}));

const downloadExcelMock = vi.mocked(downloadExcel);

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

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function renderCell<T extends object>(
  columns: unknown,
  title: string,
  record: T,
): ReactNode {
  const cols = (columns ?? []) as Array<{
    dataIndex?: string;
    title?: ReactNode;
    render?: (value: unknown, record: T, index: number) => ReactNode;
  }>;
  const col = cols.find((c) => c.title === title);
  expect(col, `missing column ${title}`).toBeDefined();
  const value =
    typeof col!.dataIndex === 'string'
      ? (record as Record<string, unknown>)[col!.dataIndex]
      : undefined;
  return col!.render ? col!.render(value, record, 0) : (value as ReactNode);
}

function columnTitles(columns: unknown): unknown[] {
  return ((columns as Array<{ title?: ReactNode }> | undefined) ?? []).map((c) => c.title);
}

function findSingleTable(tree: unknown, rowKey: string) {
  const tables = findByType(tree, Table).filter((t) => t.props.rowKey === rowKey);
  expect(tables).toHaveLength(1);
  return tables[0]!.props as {
    columns: unknown;
    pagination: { current: number; pageSize: number; onChange: (p: number, ps: number) => void } | false;
  };
}

function makeSummaryFixture() {
  return {
    stats: { loginSuccess: 120, loginFail: 34, loginLocked: 5, rateLimited: 8 },
    topEmployees: [
      {
        employeeNo: 'E001',
        userName: '张三',
        failCount: 12,
        ipCount: 2,
        lastAt: '2026-12-28T10:00:00.000Z',
      },
      {
        employeeNo: 'anonymous',
        userName: null,
        failCount: 6,
        ipCount: 1,
        lastAt: '2026-12-28T09:00:00.000Z',
      },
    ],
    topIps: [
      {
        ip: '10.1.2.3',
        failCount: 20,
        employeeCount: 4,
        firstAt: '2026-12-27T08:00:00.000Z',
        lastAt: '2026-12-28T10:00:00.000Z',
        multiAccountSuspect: true,
      },
      {
        ip: '未知来源',
        failCount: 3,
        employeeCount: 2,
        firstAt: '2026-12-27T08:00:00.000Z',
        lastAt: '2026-12-28T08:00:00.000Z',
        multiAccountSuspect: false,
      },
    ],
    lockedUsers: [
      {
        userId: 'user-locked-1',
        employeeNo: 'E001',
        name: '张三',
        roleName: '销售',
        departmentName: '销售一部',
        failedLoginCount: 5,
        lockedUntil: '2026-12-29T12:00:00.000Z',
        remainingMinutes: 14,
        lastFailIp: '10.1.2.3',
      },
    ],
  };
}

function makeOverviewFixture(overrides: Record<string, unknown> = {}) {
  return {
    totalLogs: 12345,
    earliestAt: '2021-03-04T00:00:00.000Z',
    retentionYears: 5,
    cutoff: '2021-12-29T00:00:00.000Z',
    purgeableCount: 42,
    archiveBatchCount: 3,
    archivedRecordsTotal: 900,
    ...overrides,
  };
}

function makeBatchFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'batch-1',
    fromAt: '2021-01-01T00:00:00.000Z',
    toAt: '2021-02-01T00:00:00.000Z',
    recordCount: 300,
    fileSize: 5 * 1024 * 1024,
    bucket: 'qt-attachments',
    objectKey: 'audit-archive/2026/12/a.jsonl.gz',
    sha256: 'abcdef0123456789'.repeat(4),
    triggeredById: null,
    triggeredByName: null,
    jobRunId: null,
    createdAt: '2026-12-28T02:00:00.000Z',
    ...overrides,
  };
}

describe('SecurityAuditTab 行为测试', () => {
  let messageMock: MessageMock;
  let summaryResponses: Array<{ payload: unknown; status: number }>;
  let unlockResponses: Array<{ payload: unknown; status: number }>;
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && url === '/api/operation-logs/security-unlock') {
      const next = unlockResponses.length > 1 ? unlockResponses.shift()! : unlockResponses[0]!;
      return jsonResponse(next.payload, next.status);
    }
    if (url.startsWith('/api/operation-logs/security-summary?')) {
      const next =
        summaryResponses.length > 1 ? summaryResponses.shift()! : summaryResponses[0]!;
      return jsonResponse(next.payload, next.status);
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });

  beforeEach(() => {
    sessionState.roleCode = 'ADMIN';
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ'] }];
    messageMock = makeMessageMock();
    summaryResponses = [{ payload: { code: 0, data: makeSummaryFixture() }, status: 200 }];
    unlockResponses = [{ payload: { code: 0, data: { unlocked: true } }, status: 200 }];
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('挂载仅按初始近 7 天 ISO 范围请求一次；改时间范围不自动请求，点查询才带新范围请求', async () => {
    const onViewLogs = vi.fn();
    const harness = new HookHarness(
      (p: { onViewLogs: (f: SecurityLogFilter) => void }) => SecurityAuditTab(p),
      { onViewLogs },
      { contexts: makeContexts(messageMock) },
    );
    await harness.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstUrl = new URL(String(fetchMock.mock.calls[0]![0]), 'http://localhost');
    expect(firstUrl.pathname).toBe('/api/operation-logs/security-summary');
    const from = firstUrl.searchParams.get('from') ?? '';
    const to = firstUrl.searchParams.get('to') ?? '';
    expect(from).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(to).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const spanDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    expect(spanDays).toBeGreaterThanOrEqual(7);
    expect(spanDays).toBeLessThan(8);
    expect(dayjs(from).startOf('day').valueOf()).toBe(Date.parse(from));

    const rangePickers = findByType(harness.tree, DatePicker.RangePicker);
    expect(rangePickers).toHaveLength(1);
    const rangeProps = rangePickers[0]!.props as {
      allowClear: boolean;
      onChange: (v: [dayjs.Dayjs, dayjs.Dayjs] | null) => void;
    };
    expect(rangeProps.allowClear).toBe(false);

    rangeProps.onChange([
      dayjs('2026-12-01T08:00:00.000Z'),
      dayjs('2026-12-15T10:30:00.000Z'),
    ]);
    await harness.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const queryButtons = findButtonByText(harness.tree, '查询');
    expect(queryButtons).toHaveLength(1);
    (queryButtons[0]!.props.onClick as () => void)();
    await harness.flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(String(fetchMock.mock.calls[1]![0]), 'http://localhost');
    expect(secondUrl.searchParams.get('from')).toBe('2026-12-01T08:00:00.000Z');
    expect(secondUrl.searchParams.get('to')).toBe('2026-12-15T10:30:00.000Z');
    harness.unmount();
  });

  it('无 OPERATION_LOG.UPDATE（即便 roleCode=ADMIN）隐藏立即解锁；有 UPDATE 时解锁成功并刷新概览', async () => {
    const onViewLogs = vi.fn();
    sessionState.roleCode = 'ADMIN';
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ'] }];

    const readOnlyHarness = new HookHarness(
      (p: { onViewLogs: (f: SecurityLogFilter) => void }) => SecurityAuditTab(p),
      { onViewLogs },
      { contexts: makeContexts(messageMock) },
    );
    await readOnlyHarness.flush();
    const lockedTable = findSingleTable(readOnlyHarness.tree, 'userId');
    expect(columnTitles(lockedTable.columns)).not.toContain('操作');
    expect(findButtonByText(readOnlyHarness.tree, '立即解锁')).toHaveLength(0);
    readOnlyHarness.unmount();

    fetchMock.mockClear();
    sessionState.roleCode = 'OPS';
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE'] }];
    const harness = new HookHarness(
      (p: { onViewLogs: (f: SecurityLogFilter) => void }) => SecurityAuditTab(p),
      { onViewLogs },
      { contexts: makeContexts(messageMock) },
    );
    await harness.flush();

    const lockedTable2 = findSingleTable(harness.tree, 'userId');
    expect(columnTitles(lockedTable2.columns)).toContain('操作');
    const row = makeSummaryFixture().lockedUsers[0]!;
    const cellNode = renderCell(lockedTable2.columns, '操作', row);
    const popconfirms = findByType(cellNode, Popconfirm);
    expect(popconfirms).toHaveLength(1);
    expect(popconfirms[0]!.props.title).toBe('确认立即解锁该账号？');
    expect(textOf(cellNode)).toContain('立即解锁');

    await (popconfirms[0]!.props.onConfirm as () => Promise<void>)();
    await harness.flush();

    const unlockCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === '/api/operation-logs/security-unlock',
    );
    expect(unlockCalls).toHaveLength(1);
    const init = unlockCalls[0]![1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ userId: 'user-locked-1', clearIpLimit: true });
    expect(messageMock.success).toHaveBeenCalledWith('已解锁');
    const summaryCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).startsWith('/api/operation-logs/security-summary?'),
    );
    expect(summaryCalls).toHaveLength(2);
    harness.unmount();
  });

  it('解锁失败提示后端 message 且不提示已解锁', async () => {
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE'] }];
    unlockResponses = [{ payload: { code: 404, message: '账号不存在' }, status: 404 }];
    const harness = new HookHarness(
      (p: { onViewLogs: (f: SecurityLogFilter) => void }) => SecurityAuditTab(p),
      { onViewLogs: vi.fn() },
      { contexts: makeContexts(messageMock) },
    );
    await harness.flush();

    const lockedTable = findSingleTable(harness.tree, 'userId');
    const row = makeSummaryFixture().lockedUsers[0]!;
    const popconfirm = findByType(renderCell(lockedTable.columns, '操作', row), Popconfirm)[0]!;
    await (popconfirm.props.onConfirm as () => Promise<void>)();
    await harness.flush();

    expect(messageMock.error).toHaveBeenCalledWith('账号不存在');
    expect(messageMock.success).not.toHaveBeenCalledWith('已解锁');
    harness.unmount();
  });

  it('排行渲染未注册 Tag 与一 IP 多账号橙 Tag，日志按钮回调参数符合契约', async () => {
    const onViewLogs = vi.fn();
    const harness = new HookHarness(
      (p: { onViewLogs: (f: SecurityLogFilter) => void }) => SecurityAuditTab(p),
      { onViewLogs },
      { contexts: makeContexts(messageMock) },
    );
    await harness.flush();
    const fixture = makeSummaryFixture();

    const empTable = findSingleTable(harness.tree, 'employeeNo');
    const empCell0 = renderCell(empTable.columns, '工号', fixture.topEmployees[0]!);
    const empCell1 = renderCell(empTable.columns, '工号', fixture.topEmployees[1]!);
    expect(textOf(empCell0)).toContain('E001');
    expect(textOf(empCell0)).toContain('张三');
    expect(textOf(empCell0)).not.toContain('未注册工号');
    expect(textOf(empCell1)).toContain('anonymous');
    expect(textOf(empCell1)).toContain('未注册工号');

    const empAction0 = renderCell(empTable.columns, '操作', fixture.topEmployees[0]!);
    const empAction1 = renderCell(empTable.columns, '操作', fixture.topEmployees[1]!);
    (findButtonByText(empAction0, '日志')[0]!.props.onClick as () => void)();
    (findButtonByText(empAction1, '日志')[0]!.props.onClick as () => void)();
    expect(onViewLogs).toHaveBeenNthCalledWith(1, { entity: 'Auth', keyword: 'E001' });
    expect(onViewLogs).toHaveBeenNthCalledWith(2, { entity: 'Auth', keyword: 'anonymous' });

    const ipTable = findSingleTable(harness.tree, 'ip');
    const ipCell0 = renderCell(ipTable.columns, 'IP', fixture.topIps[0]!);
    const ipCell1 = renderCell(ipTable.columns, 'IP', fixture.topIps[1]!);
    const orangeTags = findByType(ipCell0, Tag).filter(
      (t) => t.props.color === 'orange' && t.props.children === '一 IP 多账号',
    );
    expect(orangeTags).toHaveLength(1);
    expect(findByType(ipCell1, Tag)).toHaveLength(0);

    const ipAction0 = renderCell(ipTable.columns, '操作', fixture.topIps[0]!);
    const ipAction1 = renderCell(ipTable.columns, '操作', fixture.topIps[1]!);
    (findButtonByText(ipAction0, '日志')[0]!.props.onClick as () => void)();
    (findButtonByText(ipAction1, '日志')[0]!.props.onClick as () => void)();
    expect(onViewLogs).toHaveBeenNthCalledWith(3, {
      ip: '10.1.2.3',
      entity: 'Auth',
      status: 'FAILURE',
    });
    expect(onViewLogs).toHaveBeenNthCalledWith(4, {
      ip: undefined,
      entity: 'Auth',
      status: 'FAILURE',
    });

    // 本组件 antd 6 属性合规：Alert 用 title 而非 message，Statistic 不用废弃 valueStyle
    for (const alert of findByType(harness.tree, Alert)) {
      expect('message' in alert.props).toBe(false);
    }
    for (const stat of findByType(harness.tree, Statistic)) {
      expect('valueStyle' in stat.props).toBe(false);
    }
    harness.unmount();
  });

  it('加载失败展示错误 Alert 与重试按钮，重试成功后恢复统计卡', async () => {
    summaryResponses = [
      { payload: { code: 403, message: '无操作日志查看权限' }, status: 403 },
      { payload: { code: 0, data: makeSummaryFixture() }, status: 200 },
    ];
    const harness = new HookHarness(
      (p: { onViewLogs: (f: SecurityLogFilter) => void }) => SecurityAuditTab(p),
      { onViewLogs: vi.fn() },
      { contexts: makeContexts(messageMock) },
    );
    await harness.flush();

    let alerts = findByType(harness.tree, Alert);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.props.type).toBe('error');
    expect(alerts[0]!.props.title).toBe('安全审计数据加载失败');
    expect(alerts[0]!.props.description).toBe('无操作日志查看权限');
    expect(alerts[0]!.props.children).toBeUndefined();

    const retryBtn = findButtonByText(alerts[0]!.props.action, '重试')[0]!;
    (retryBtn.props.onClick as () => void)();
    await harness.flush();

    alerts = findByType(harness.tree, Alert);
    expect(alerts).toHaveLength(0);
    const statValues = new Map(
      findByType(harness.tree, Statistic).map((s) => [s.props.title, s.props.value]),
    );
    expect(statValues.get('登录成功')).toBe(120);
    expect(statValues.get('登录失败')).toBe(34);
    expect(statValues.get('账号锁定')).toBe(5);
    expect(statValues.get('IP 限速拦截')).toBe(8);
    harness.unmount();
  });
});

describe('RetentionTab 行为测试', () => {
  let messageMock: MessageMock;
  let overviewFixture: Record<string, unknown>;
  let archiveRunImpl: (() => Promise<Response>) | null;
  let overviewError: { message: string; status: number } | null;
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'POST' && url === '/api/operation-logs/archive-run') {
      if (!archiveRunImpl) throw new Error('archiveRunImpl not configured');
      return archiveRunImpl();
    }
    if (url === '/api/operation-logs/retention-overview') {
      if (overviewError) {
        return jsonResponse(
          { code: 403, message: overviewError.message },
          overviewError.status,
        );
      }
      return jsonResponse({ code: 0, data: overviewFixture });
    }
    if (url.startsWith('/api/operation-logs/archive-batches?')) {
      return jsonResponse({
        code: 0,
        data: { list: [makeBatchFixture()], total: 45, page: 1, pageSize: 20 },
      });
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });

  beforeEach(() => {
    sessionState.roleCode = 'ADMIN';
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ'] }];
    messageMock = makeMessageMock();
    overviewFixture = makeOverviewFixture();
    overviewError = null;
    archiveRunImpl = async () =>
      jsonResponse({ code: 0, data: { jobRun: { status: 'SUCCESS', updated: 15 } } });
    fetchMock.mockClear();
    downloadExcelMock.mockReset();
    downloadExcelMock.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mountRetention() {
    const harness = new HookHarness(
      () => RetentionTab(),
      {},
      { contexts: makeContexts(messageMock) },
    );
    return harness;
  }

  it('挂载并发拉取概览与首页批次，统计卡文案正确，无 EXPORT/UPDATE 权限隐藏下载且禁用执行', async () => {
    const harness = mountRetention();
    await harness.flush();

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls).toContain('/api/operation-logs/retention-overview');
    expect(urls).toContain('/api/operation-logs/archive-batches?page=1&pageSize=20');

    const statValues = new Map(
      findByType(harness.tree, Statistic).map((s) => [s.props.title, s.props.value]),
    );
    expect(statValues.get('日志总条数')).toBe(12345);
    expect(statValues.get('最早日志时间')).toBe(
      formatDate('2021-03-04T00:00:00.000Z'),
    );
    expect(statValues.get('当前保留年限')).toBe('5 年');
    expect(statValues.get('预计可归档条数')).toBe(42);

    const panels = findByType(harness.tree, ConfigScopePanel);
    expect(panels).toHaveLength(1);
    expect(panels[0]!.props.scope).toBe('operationLog');
    expect(panels[0]!.props.readOnly).toBe(true);
    expect(typeof panels[0]!.props.onSaved).toBe('function');

    const runButtons = findButtonByText(harness.tree, '立即执行一次归档清理');
    expect(runButtons).toHaveLength(1);
    expect(runButtons[0]!.props.disabled).toBe(true);

    const batchTable = findSingleTable(harness.tree, 'id');
    expect(columnTitles(batchTable.columns)).not.toContain('操作');
    expect(findButtonByText(harness.tree, '下载归档包')).toHaveLength(0);

    const batchRow = makeBatchFixture();
    expect(renderCell(batchTable.columns, '文件大小', batchRow)).toBe('5.0 MB');
    expect(textOf(renderCell(batchTable.columns, '执行人', batchRow))).toBe('系统 cron');
    expect(textOf(renderCell(batchTable.columns, 'SHA-256', batchRow))).toContain('abcdef012345…');
    const tooltip = findByType(renderCell(batchTable.columns, 'SHA-256', batchRow), Tooltip)[0]!;
    expect(tooltip.props.title).toBe(batchRow.sha256);
    expect(
      renderCell(batchTable.columns, 'SHA-256', { ...batchRow, sha256: null }),
    ).toBe('—');

    for (const alert of findByType(harness.tree, Alert)) {
      expect('message' in alert.props).toBe(false);
    }
    for (const stat of findByType(harness.tree, Statistic)) {
      expect('valueStyle' in stat.props).toBe(false);
    }
    harness.unmount();
  });

  it('earliestAt 为 null 时最早日志显示 —，purgeableCount 为 0 时即使有 UPDATE 也禁用执行', async () => {
    overviewFixture = makeOverviewFixture({ earliestAt: null, purgeableCount: 0 });
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE'] }];
    const harness = mountRetention();
    await harness.flush();

    const statValues = new Map(
      findByType(harness.tree, Statistic).map((s) => [s.props.title, s.props.value]),
    );
    expect(statValues.get('最早日志时间')).toBe('—');
    expect(statValues.get('预计可归档条数')).toBe(0);
    expect(findButtonByText(harness.tree, '立即执行一次归档清理')[0]!.props.disabled).toBe(true);
    harness.unmount();
  });

  it('有 EXPORT/UPDATE 权限显示下载按钮并调用 downloadExcel，下载异常走 message.error；分页受控请求对应页码', async () => {
    sessionState.roleCode = 'FINANCE';
    sessionState.permissions = [
      { resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE', 'EXPORT'] },
    ];
    const harness = mountRetention();
    await harness.flush();

    const panels = findByType(harness.tree, ConfigScopePanel);
    expect(panels[0]!.props.readOnly).toBe(false);
    expect(findButtonByText(harness.tree, '立即执行一次归档清理')[0]!.props.disabled).toBe(false);

    const batchTable = findSingleTable(harness.tree, 'id');
    const row = makeBatchFixture();
    const downloadBtn = findButtonByText(
      renderCell(batchTable.columns, '操作', row),
      '下载归档包',
    )[0]!;
    (downloadBtn.props.onClick as () => void)();
    await harness.flush();
    expect(downloadExcelMock).toHaveBeenCalledWith(
      '/api/operation-logs/archive-batches/batch-1/download',
      'operation-log-archive-batch-1.jsonl.gz',
    );

    downloadExcelMock.mockRejectedValueOnce(new Error('下载失败: HTTP 403'));
    (downloadBtn.props.onClick as () => void)();
    await harness.flush();
    expect(messageMock.error).toHaveBeenCalledWith('下载失败: HTTP 403');

    const pagination = batchTable.pagination;
    expect(pagination).not.toBe(false);
    if (pagination !== false) {
      pagination.onChange(3, 50);
    }
    await harness.flush();
    expect(
      fetchMock.mock.calls.some(
        ([u]) => String(u) === '/api/operation-logs/archive-batches?page=3&pageSize=50',
      ),
    ).toBe(true);
    harness.unmount();
  });

  it('ConfigScopePanel onSaved 后自动重新拉取留存概览并更新当前保留年限', async () => {
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE'] }];
    const harness = mountRetention();
    await harness.flush();

    overviewFixture = makeOverviewFixture({ retentionYears: 7, purgeableCount: 10 });
    const panel = findByType(harness.tree, ConfigScopePanel)[0]!;
    (panel.props.onSaved as () => void)();
    await harness.flush();

    const overviewCalls = fetchMock.mock.calls.filter(
      ([u]) => String(u) === '/api/operation-logs/retention-overview',
    );
    expect(overviewCalls.length).toBeGreaterThanOrEqual(2);
    const statValues = new Map(
      findByType(harness.tree, Statistic).map((s) => [s.props.title, s.props.value]),
    );
    expect(statValues.get('当前保留年限')).toBe('7 年');
    harness.unmount();
  });

  it('runNow 覆盖 SUCCESS / PARTIAL / FAILED / jobRun=null 四种返回并刷新当前页批次与概览', async () => {
    sessionState.permissions = [
      { resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE', 'EXPORT'] },
    ];

    const cases: Array<{
      label: string;
      jobRun: unknown;
      assertMessage: (m: MessageMock) => void;
    }> = [
      {
        label: 'SUCCESS',
        jobRun: { status: 'SUCCESS', updated: 27, errorMessage: null },
        assertMessage: (m) => {
          expect(m.success).toHaveBeenCalledWith('归档清理完成，本次清理 27 条超期日志');
        },
      },
      {
        label: 'PARTIAL',
        jobRun: { status: 'PARTIAL', updated: 3, errorMessage: '部分批次删除失败' },
        assertMessage: (m) => {
          expect(m.warning).toHaveBeenCalledWith('部分批次删除失败');
        },
      },
      {
        label: 'PARTIAL 默认文案',
        jobRun: { status: 'PARTIAL', updated: 0, errorMessage: null },
        assertMessage: (m) => {
          expect(m.warning).toHaveBeenCalledWith('归档部分完成');
        },
      },
      {
        label: 'FAILED 无 errorMessage',
        jobRun: { status: 'FAILED', updated: 0, errorMessage: null },
        assertMessage: (m) => {
          expect(m.error).toHaveBeenCalledWith(
            '归档清理失败，请到系统概览任务记录查看详情',
          );
        },
      },
      {
        label: 'jobRun 为 null',
        jobRun: null,
        assertMessage: (m) => {
          expect(m.info).toHaveBeenCalledWith('本次未执行（可能有同名任务正在运行）');
        },
      },
    ];

    for (const item of cases) {
      archiveRunImpl = async () =>
        jsonResponse({ code: 0, data: { jobRun: item.jobRun } });
      messageMock = makeMessageMock();
      const contexts = makeContexts(messageMock);
      const harness = new HookHarness(() => RetentionTab(), {}, { contexts });
      await harness.flush();

      const pagination = findSingleTable(harness.tree, 'id').pagination;
      expect(pagination).not.toBe(false);
      if (pagination !== false) pagination.onChange(2, 20);
      await harness.flush();

      messageMock.success.mockClear();
      messageMock.warning.mockClear();
      messageMock.error.mockClear();
      messageMock.info.mockClear();
      fetchMock.mockClear();

      const popconfirm = findByType(harness.tree, Popconfirm).find(
        (p) => findButtonByText(p.props.children, '立即执行一次归档清理').length === 1,
      );
      expect(popconfirm, item.label).toBeDefined();
      (popconfirm!.props.onConfirm as () => void)();
      await harness.flush();

      item.assertMessage(messageMock);
      expect(
        fetchMock.mock.calls.some(([u]) => String(u) === '/api/operation-logs/archive-run'),
        item.label,
      ).toBe(true);
      expect(
        fetchMock.mock.calls.some(
          ([u]) => String(u) === '/api/operation-logs/retention-overview',
        ),
        item.label,
      ).toBe(true);
      expect(
        fetchMock.mock.calls.some(
          ([u]) => String(u) === '/api/operation-logs/archive-batches?page=2&pageSize=20',
        ),
        item.label,
      ).toBe(true);
      expect(
        findButtonByText(harness.tree, '立即执行一次归档清理')[0]!.props.loading,
        item.label,
      ).toBe(false);
      harness.unmount();
    }
  });

  it('runNow 网络异常与业务失败 code!==0 时捕获报错、恢复 loading 并刷新', async () => {
    sessionState.permissions = [{ resource: 'OPERATION_LOG', actions: ['READ', 'UPDATE'] }];
    const harness = mountRetention();
    await harness.flush();

    archiveRunImpl = async () => {
      throw new Error('网络连接中断');
    };
    messageMock.error.mockClear();
    const popconfirm = findByType(harness.tree, Popconfirm).find(
      (p) => findButtonByText(p.props.children, '立即执行一次归档清理').length === 1,
    )!;
    (popconfirm.props.onConfirm as () => void)();
    await harness.flush();
    expect(messageMock.error).toHaveBeenCalledWith('网络连接中断');
    expect(findButtonByText(harness.tree, '立即执行一次归档清理')[0]!.props.loading).toBe(false);

    archiveRunImpl = async () =>
      jsonResponse({ code: 403, message: '无权限执行归档' }, 403);
    messageMock.error.mockClear();
    (popconfirm.props.onConfirm as () => void)();
    await harness.flush();
    expect(messageMock.error).toHaveBeenCalledWith('无权限执行归档');
    expect(findButtonByText(harness.tree, '立即执行一次归档清理')[0]!.props.loading).toBe(false);
    harness.unmount();
  });

  it('概览加载失败显示带重试的错误 Alert，点击重试恢复', async () => {
    overviewError = { message: '无操作日志查看权限', status: 403 };
    const harness = mountRetention();
    await harness.flush();

    const errorAlert = findByType(harness.tree, Alert).find(
      (a) => a.props.title === '留存概览加载失败',
    );
    expect(errorAlert).toBeDefined();
    expect(errorAlert!.props.description).toBe('无操作日志查看权限');

    overviewError = null;
    (findButtonByText(errorAlert!.props.action, '重试')[0]!.props.onClick as () => void)();
    await harness.flush();
    expect(
      findByType(harness.tree, Alert).filter((a) => a.props.title === '留存概览加载失败'),
    ).toHaveLength(0);
    harness.unmount();
  });
});
