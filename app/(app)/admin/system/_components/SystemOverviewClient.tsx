'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  Alert,
  App as AntdApp,
  Button,
  Card,
  Col,
  Drawer,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { formatDateTime } from '@/lib/shared/format';
import { formatBytes } from '@/lib/shared/format-bytes';
import { formatDurationMs, formatUptime } from '@/lib/shared/format-duration';
import type { SystemHealthReport } from '@/server/services/system/health';

type JobOverviewLastRunView = {
  id: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  created: number;
  scanned: number;
  updated: number;
  errorMessage: string | null;
  summary: unknown;
};

type JobOverviewView = {
  code: string;
  name: string;
  description: string;
  scheduleText: string;
  minIntervalHours: number | null;
  timeoutMs: number;
  manualEnabled: boolean;
  running: boolean;
  lastRun: JobOverviewLastRunView | null;
  nextEligibleAt: string | null;
};

type JobRunRowView = {
  id: string;
  jobName: string;
  status: string;
  triggerType: string;
  triggeredById: string | null;
  triggeredByName: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  scanned: number;
  created: number;
  updated: number;
  errorMessage: string | null;
  summary: unknown;
};

type JobRunListView = {
  list: JobRunRowView[];
  total: number;
  page: number;
  pageSize: number;
};

type AiBudgetView = {
  monthlyBudgetUsd: number | null;
  usedUsd: number;
  percent: number | null;
  mode: 'WARN' | 'BLOCK';
  warnPercent: number;
  blockedCountThisMonth?: number;
};

type RunJobData =
  | {
      kind: 'single';
      skipped: boolean;
      reason: string | null;
      nextRunAt: string | null;
      jobRun: { status: string; errorMessage?: string | null } | null;
    }
  | {
      kind: 'all';
      results?: Array<{ job?: string; error?: string; skipped?: boolean }>;
    };

const STATUS_META: Record<string, { color: string; label: string }> = {
  SUCCESS: { color: 'green', label: '成功' },
  PARTIAL: { color: 'orange', label: '部分完成' },
  FAILED: { color: 'red', label: '失败' },
  TIMEOUT: { color: 'red', label: '超时' },
  RUNNING: { color: 'processing', label: '运行中' },
};

const TRIGGER_TYPE_OPTIONS = [
  { value: 'CRON', label: '定时' },
  { value: 'MANUAL', label: '手动' },
];

const STATUS_OPTIONS = [
  { value: 'SUCCESS', label: '成功' },
  { value: 'PARTIAL', label: '部分完成' },
  { value: 'FAILED', label: '失败' },
  { value: 'TIMEOUT', label: '超时' },
  { value: 'RUNNING', label: '运行中' },
];

function StatusTag({ status }: { status: string }) {
  const meta = STATUS_META[status] ?? { color: 'default', label: status || '—' };
  return <Tag color={meta.color}>{meta.label}</Tag>;
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        gap: 8,
        lineHeight: '24px',
        fontSize: 13,
      }}
    >
      <span style={{ color: 'rgba(0, 0, 0, 0.45)', flexShrink: 0 }}>{label}</span>
      <span style={{ textAlign: 'right', minWidth: 0, overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  );
}

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'include', ...init });
  } catch {
    throw new Error('网络异常，请稍后重试');
  }
  let body: { code?: number; data?: T; message?: string };
  try {
    body = (await res.json()) as { code?: number; data?: T; message?: string };
  } catch {
    throw new Error(`请求失败（HTTP ${res.status}）`);
  }
  if (body.code !== 0) {
    throw new Error(body.message || `请求失败（HTTP ${res.status}）`);
  }
  return body.data as T;
}

function renderRunExpand(r: JobRunRowView) {
  return (
    <div style={{ minWidth: 0 }}>
      <pre
        style={{
          maxHeight: 240,
          overflow: 'auto',
          margin: 0,
          padding: 8,
          fontSize: 12,
          background: '#fafafa',
          borderRadius: 4,
        }}
      >
        {JSON.stringify(r.summary ?? {}, null, 2)}
      </pre>
      {r.errorMessage ? (
        <div style={{ marginTop: 8, color: '#cf1322', fontSize: 12, overflowWrap: 'anywhere' }}>
          错误详情：{r.errorMessage}
        </div>
      ) : null}
    </div>
  );
}

export function SystemOverviewClient() {
  const { message } = AntdApp.useApp();
  const router = useRouter();
  const sp = useSearchParams();
  const { data: session } = useSession();

  const tab = sp.get('tab') === 'runs' ? 'runs' : 'jobs';
  const permissions = session?.user?.permissions ?? [];
  const canRun = permissions.some(
    (p) => p.resource === RESOURCE.SYSTEM_OPS && p.actions.includes(ACTION.UPDATE)
  );
  const canAi = permissions.some(
    (p) => p.resource === RESOURCE.AI_USAGE && p.actions.includes(ACTION.READ)
  );

  const [health, setHealth] = useState<SystemHealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [jobs, setJobs] = useState<JobOverviewView[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [aiBudget, setAiBudget] = useState<AiBudgetView | null>(null);
  const [runningJobCode, setRunningJobCode] = useState<string | null>(null);
  const runLockRef = useRef(false);
  const [refreshing, setRefreshing] = useState(false);

  const [runs, setRuns] = useState<JobRunRowView[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsLoading, setRunsLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [draftJobName, setDraftJobName] = useState('');
  const [draftStatus, setDraftStatus] = useState('');
  const [draftTriggerType, setDraftTriggerType] = useState('');
  const [queryJobName, setQueryJobName] = useState('');
  const [queryStatus, setQueryStatus] = useState('');
  const [queryTriggerType, setQueryTriggerType] = useState('');

  const [historyJobCode, setHistoryJobCode] = useState<string | null>(null);
  const [historyRuns, setHistoryRuns] = useState<JobRunRowView[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const runsReqSeqRef = useRef(0);
  const historyReqSeqRef = useRef(0);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadHealth = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      if (!silent) setHealthLoading(true);
      try {
        const data = await fetchJson<SystemHealthReport>('/api/system/health');
        if (mountedRef.current) setHealth(data);
      } catch (e) {
        if (!silent && mountedRef.current) message.error(errorText(e, '加载健康状态失败'));
      } finally {
        if (!silent && mountedRef.current) setHealthLoading(false);
      }
    },
    [message]
  );

  const loadJobs = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      if (!silent) setJobsLoading(true);
      try {
        const data = await fetchJson<JobOverviewView[]>('/api/system/jobs');
        if (mountedRef.current) setJobs(Array.isArray(data) ? data : []);
      } catch (e) {
        if (!silent && mountedRef.current) message.error(errorText(e, '加载定时任务失败'));
      } finally {
        if (!silent && mountedRef.current) setJobsLoading(false);
      }
    },
    [message]
  );

  const loadAiBudget = useCallback(async () => {
    try {
      const data = await fetchJson<AiBudgetView>('/api/admin/ai-usage/budget');
      if (mountedRef.current) setAiBudget(data);
    } catch {
      if (mountedRef.current) setAiBudget(null);
    }
  }, []);

  const loadRuns = useCallback(
    async (opts?: { silent?: boolean }) => {
      const seq = ++runsReqSeqRef.current;
      const silent = opts?.silent ?? false;
      if (!silent) setRunsLoading(true);
      try {
        const qs = new URLSearchParams();
        qs.set('page', String(page));
        qs.set('pageSize', String(pageSize));
        if (queryJobName) qs.set('jobName', queryJobName);
        if (queryStatus) qs.set('status', queryStatus);
        if (queryTriggerType) qs.set('triggerType', queryTriggerType);
        const data = await fetchJson<JobRunListView>(`/api/system/job-runs?${qs.toString()}`);
        if (seq !== runsReqSeqRef.current || !mountedRef.current) return;
        setRuns(Array.isArray(data.list) ? data.list : []);
        setRunsTotal(typeof data.total === 'number' ? data.total : 0);
      } catch (e) {
        if (seq !== runsReqSeqRef.current || !mountedRef.current) return;
        if (!silent) message.error(errorText(e, '加载运行记录失败'));
      } finally {
        if (seq === runsReqSeqRef.current && mountedRef.current) setRunsLoading(false);
      }
    },
    [page, pageSize, queryJobName, queryStatus, queryTriggerType, message]
  );

  const openHistory = useCallback(
    async (jobName: string) => {
      const seq = ++historyReqSeqRef.current;
      setHistoryJobCode(jobName);
      setHistoryRuns([]);
      setHistoryLoading(true);
      try {
        const data = await fetchJson<JobRunListView>(
          `/api/system/job-runs?jobName=${encodeURIComponent(jobName)}&page=1&pageSize=50`
        );
        if (seq !== historyReqSeqRef.current || !mountedRef.current) return;
        setHistoryRuns(Array.isArray(data.list) ? data.list : []);
      } catch (e) {
        if (seq !== historyReqSeqRef.current || !mountedRef.current) return;
        setHistoryRuns([]);
        message.error(errorText(e, '加载执行历史失败'));
      } finally {
        if (seq === historyReqSeqRef.current && mountedRef.current) setHistoryLoading(false);
      }
    },
    [message]
  );

  const closeHistory = useCallback(() => {
    historyReqSeqRef.current += 1;
    setHistoryJobCode(null);
    setHistoryRuns([]);
    setHistoryLoading(false);
  }, []);

  // 首屏加载健康与任务；任务列表同时供 runs Tab 的任务 Select 生成 options（即使直接进入 ?tab=runs）。
  useEffect(() => {
    void loadHealth();
    void loadJobs();
  }, [loadHealth, loadJobs]);

  // AI 预算仅在具备 AI_USAGE.READ 时请求；失败静默降级不弹 toast。
  useEffect(() => {
    if (!canAi) {
      setAiBudget(null);
      return;
    }
    void loadAiBudget();
  }, [canAi, loadAiBudget]);

  // 切换到 runs Tab 或分页/已提交筛选变化时加载运行记录（依赖均为基本类型/稳定回调）。
  useEffect(() => {
    if (tab === 'runs') {
      void loadRuns();
    }
  }, [tab, loadRuns]);

  // 仅存在 running 任务时开启 5s 轮询，卸载或不再 running 时 clearInterval。
  const hasRunningJob = jobs.some((j) => j.running);
  useEffect(() => {
    if (!hasRunningJob) return;
    const timer = setInterval(() => {
      void loadJobs({ silent: true });
      if (tab === 'runs') void loadRuns({ silent: true });
    }, 5000);
    return () => clearInterval(timer);
  }, [hasRunningJob, loadJobs, tab, loadRuns]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        loadHealth(),
        loadJobs(),
        ...(tab === 'runs' ? [loadRuns()] : []),
      ]);
      if (canAi) void loadAiBudget();
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [loadHealth, loadJobs, loadRuns, tab, canAi, loadAiBudget]);

  const runJob = useCallback(
    async (jobName: string) => {
      if (runLockRef.current) return;
      runLockRef.current = true;
      setRunningJobCode(jobName);
      try {
        const d = await fetchJson<RunJobData>('/api/system/jobs/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobName }),
        });
        if (d.kind === 'single') {
          if (d.skipped) {
            message.info(d.reason || '本次跳过未执行');
          } else if (d.jobRun?.status === 'SUCCESS') {
            message.success('执行成功');
          } else if (d.jobRun?.status === 'PARTIAL') {
            message.warning(
              d.jobRun?.errorMessage ? `部分完成：${d.jobRun.errorMessage}` : '部分完成'
            );
          } else {
            message.error(
              d.jobRun?.errorMessage
                ? `任务执行失败：${d.jobRun.errorMessage}`
                : '任务执行失败'
            );
          }
        } else if (d.kind === 'all') {
          const results = d.results ?? [];
          const failed = results.filter((r) => Boolean(r.error));
          if (failed.length > 0) {
            const names = failed
              .map((r) => r.job)
              .filter(Boolean)
              .slice(0, 5)
              .join('、');
            message.warning(
              `部分任务执行失败（${failed.length}/${results.length} 项${names ? `：${names}` : ''}），详情见运行记录`
            );
          } else {
            message.success(`已执行到期任务（共返回 ${d.results?.length ?? 0} 项结果），详情见运行记录`);
          }
        }
      } catch (e) {
        message.error(errorText(e, '执行失败'));
      } finally {
        runLockRef.current = false;
        if (mountedRef.current) setRunningJobCode(null);
        void Promise.allSettled([
          loadJobs({ silent: true }),
          loadHealth({ silent: true }),
          ...(tab === 'runs' ? [loadRuns({ silent: true })] : []),
        ]);
        if (historyJobCode) void openHistory(historyJobCode);
      }
    },
    [message, loadJobs, loadHealth, tab, loadRuns, historyJobCode, openHistory]
  );

  const handleSearchRuns = useCallback(() => {
    const changed =
      page !== 1 ||
      queryJobName !== draftJobName ||
      queryStatus !== draftStatus ||
      queryTriggerType !== draftTriggerType;
    if (page !== 1) setPage(1);
    setQueryJobName(draftJobName);
    setQueryStatus(draftStatus);
    setQueryTriggerType(draftTriggerType);
    if (!changed) void loadRuns();
  }, [
    page,
    queryJobName,
    queryStatus,
    queryTriggerType,
    draftJobName,
    draftStatus,
    draftTriggerType,
    loadRuns,
  ]);

  const jobNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const j of jobs) m.set(j.code, j.name);
    return m;
  }, [jobs]);

  const jobOptions = useMemo(
    () => jobs.map((j) => ({ value: j.code, label: `${j.name}（${j.code}）` })),
    [jobs]
  );

  const jobsColumns: ColumnsType<JobOverviewView> = [
    {
      title: '任务名称',
      dataIndex: 'name',
      width: 190,
      render: (_, r) => (
        <div>
          <div>
            {r.name}
            {r.running ? (
              <Tag color="processing" style={{ marginLeft: 6 }}>
                运行中
              </Tag>
            ) : null}
          </div>
          <div style={{ color: 'rgba(0, 0, 0, 0.45)', fontSize: 12 }}>{r.code}</div>
        </div>
      ),
    },
    {
      title: '说明',
      dataIndex: 'description',
      width: 200,
      ellipsis: { showTitle: false },
      render: (v: string) => (
        <Tooltip placement="topLeft" title={v}>
          {v || '—'}
        </Tooltip>
      ),
    },
    {
      title: '调度策略',
      dataIndex: 'scheduleText',
      width: 140,
    },
    {
      title: '上次执行',
      width: 215,
      render: (_, r) =>
        r.lastRun ? (
          <div>
            <div>
              <StatusTag status={r.lastRun.status} />
              <span style={{ fontSize: 12 }}>{formatDateTime(r.lastRun.startedAt)}</span>
            </div>
            <div style={{ fontSize: 12, color: 'rgba(0, 0, 0, 0.45)', marginTop: 2 }}>
              耗时 {formatDurationMs(r.lastRun.durationMs)}
            </div>
            {r.lastRun.errorMessage ? (
              <Tooltip title={r.lastRun.errorMessage}>
                <div
                  style={{
                    fontSize: 12,
                    color: '#cf1322',
                    maxWidth: 195,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {r.lastRun.errorMessage}
                </div>
              </Tooltip>
            ) : null}
          </div>
        ) : (
          '从未执行'
        ),
    },
    {
      title: '产出',
      width: 150,
      render: (_, r) =>
        r.lastRun
          ? `扫 ${r.lastRun.scanned} / 新 ${r.lastRun.created} / 改 ${r.lastRun.updated}`
          : '—',
    },
    {
      title: '下次可执行',
      width: 155,
      render: (_, r) => (r.nextEligibleAt ? formatDateTime(r.nextEligibleAt) : '现在可执行'),
    },
    {
      title: '操作',
      width: 165,
      fixed: 'right',
      render: (_, r) => (
        <Space size={4} wrap={false}>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            disabled={!canRun || runningJobCode !== null || r.running || !r.manualEnabled || Boolean(r.nextEligibleAt)}
            loading={runningJobCode === r.code}
            onClick={() => void runJob(r.code)}
          >
            立即执行
          </Button>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() => void openHistory(r.code)}
          >
            历史
          </Button>
        </Space>
      ),
    },
  ];

  const runsColumns: ColumnsType<JobRunRowView> = [
    {
      title: '任务',
      dataIndex: 'jobName',
      width: 200,
      render: (jobName: string) => {
        const name = jobNameMap.get(jobName);
        return (
          <div>
            <div>{name ?? jobName}</div>
            {name ? (
              <div style={{ color: 'rgba(0, 0, 0, 0.45)', fontSize: 12 }}>{jobName}</div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 105,
      render: (status: string) => <StatusTag status={status} />,
    },
    {
      title: '触发方式',
      dataIndex: 'triggerType',
      width: 100,
      render: (v: string) => (v === 'CRON' ? '定时' : v === 'MANUAL' ? '手动' : v),
    },
    {
      title: '触发人',
      width: 130,
      render: (_, r) => r.triggeredByName ?? '系统 cron',
    },
    {
      title: '开始时间',
      dataIndex: 'startedAt',
      width: 160,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 105,
      render: (v: number | null) => formatDurationMs(v),
    },
    {
      title: '错误信息',
      dataIndex: 'errorMessage',
      width: 240,
      ellipsis: { showTitle: false },
      render: (v: string | null) =>
        v ? (
          <Tooltip placement="topLeft" title={v}>
            <span style={{ color: '#cf1322' }}>{v}</span>
          </Tooltip>
        ) : (
          '—'
        ),
    },
  ];

  const historyColumns: ColumnsType<JobRunRowView> = [
    {
      title: '状态',
      dataIndex: 'status',
      width: 95,
      render: (status: string) => <StatusTag status={status} />,
    },
    {
      title: '开始时间',
      dataIndex: 'startedAt',
      width: 145,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 90,
      render: (v: number | null) => formatDurationMs(v),
    },
    {
      title: '错误摘要',
      dataIndex: 'errorMessage',
      width: 190,
      ellipsis: { showTitle: false },
      render: (v: string | null) =>
        v ? (
          <Tooltip placement="topLeft" title={v}>
            <span style={{ color: '#cf1322' }}>{v}</span>
          </Tooltip>
        ) : (
          '—'
        ),
    },
  ];

  const showBudgetAlert = Boolean(
    canAi &&
      aiBudget &&
      aiBudget.percent !== null &&
      aiBudget.percent >= aiBudget.warnPercent
  );

  const historyJobNameText = historyJobCode ? jobNameMap.get(historyJobCode) : undefined;

  const jobsTabContent = (
    <div style={{ minWidth: 0 }}>
      {(health?.alerts.length ?? 0) > 0 || showBudgetAlert ? (
        <div style={{ marginBottom: 4 }}>
          {health?.alerts.map((a) => (
            <Alert
              key={a.code + a.message}
              type={a.level === 'critical' ? 'error' : 'warning'}
              showIcon
              title={a.message}
              style={{ marginBottom: 8 }}
            />
          ))}
          {showBudgetAlert && aiBudget && aiBudget.percent !== null ? (
            <Alert
              type={aiBudget.percent >= 100 ? 'error' : 'warning'}
              showIcon
              title={
                <span>
                  AI 月预算告警：本月已用 ${aiBudget.usedUsd.toFixed(2)}，预算 $
                  {aiBudget.monthlyBudgetUsd ?? '—'}（{aiBudget.percent}%），模式 {aiBudget.mode}
                  （{aiBudget.mode === 'BLOCK' ? '超额拦截' : '仅告警'}）。{' '}
                  <Link href="/admin/ai-usage?tab=overview">查看 AI 用量</Link>
                </span>
              }
              style={{ marginBottom: 8 }}
            />
          ) : null}
        </div>
      ) : null}

      <div style={{ marginBottom: 12 }}>
        <Row gutter={[12, 12]}>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" title="应用运行">
              <InfoRow label="状态">
                {health ? (
                  <Tag color={health.app.ok ? 'green' : 'red'}>
                    {health.app.ok ? '正常' : '异常'}
                  </Tag>
                ) : (
                  '—'
                )}
              </InfoRow>
              <InfoRow label="版本">{health?.app.version ?? '—'}</InfoRow>
              <InfoRow label="运行时长">
                {health ? formatUptime(health.app.uptimeSeconds) : '—'}
              </InfoRow>
              <InfoRow label="启动时间">
                {health?.app.startedAt ? formatDateTime(health.app.startedAt) : '—'}
              </InfoRow>
              <InfoRow label="Node 版本">{health?.app.nodeVersion ?? '—'}</InfoRow>
              <InfoRow label="内存 RSS">
                {health?.app.memoryRssMb != null ? `${health.app.memoryRssMb} MB` : '—'}
              </InfoRow>
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" title="数据库">
              <InfoRow label="状态">
                {health ? (
                  <Tag color={health.database.ok ? 'green' : 'red'}>
                    {health.database.ok ? '正常' : '异常'}
                  </Tag>
                ) : (
                  '—'
                )}
              </InfoRow>
              <InfoRow label="延迟">
                {health?.database.latencyMs != null ? `${health.database.latencyMs} ms` : '—'}
              </InfoRow>
              <InfoRow label="库体积">
                {health?.database.sizeBytes != null
                  ? formatBytes(health.database.sizeBytes)
                  : '—'}
              </InfoRow>
              {health?.database.error ? (
                <div
                  style={{ color: '#cf1322', fontSize: 12, marginTop: 4, overflowWrap: 'anywhere' }}
                >
                  {health.database.error}
                </div>
              ) : null}
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" title="MinIO">
              <InfoRow label="状态">
                {!health ? (
                  '—'
                ) : !health.minio.configured ? (
                  <Tag>未配置</Tag>
                ) : (
                  <Tag color={health.minio.ok === true ? 'green' : health.minio.ok === false ? 'red' : 'default'}>
                    {health.minio.ok === true ? '正常' : health.minio.ok === false ? '异常' : '未知'}
                  </Tag>
                )}
              </InfoRow>
              <InfoRow label="延迟">
                {health?.minio.configured && health.minio.latencyMs != null
                  ? `${health.minio.latencyMs} ms`
                  : '—'}
              </InfoRow>
              {health?.minio.error ? (
                <div
                  style={{ color: '#cf1322', fontSize: 12, marginTop: 4, overflowWrap: 'anywhere' }}
                >
                  {health.minio.error}
                </div>
              ) : null}
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small" title="磁盘与备份">
              <InfoRow label="可用空间">
                {health && health.disk.freePercent != null
                  ? `${health.disk.freePercent.toFixed(1)}%`
                  : '—'}
              </InfoRow>
              <InfoRow label="最近成功备份">
                {health?.backup.lastSuccessAt
                  ? formatDateTime(health.backup.lastSuccessAt)
                  : '—'}
              </InfoRow>
              <InfoRow label="最近结果">
                {health?.backup.lastBackupOk == null ? (
                  '—'
                ) : health.backup.lastBackupOk ? (
                  <Tag color="green">成功</Tag>
                ) : (
                  <Tag color="red">失败</Tag>
                )}
              </InfoRow>
              <InfoRow label="文件名">{health?.backup.fileName ?? '—'}</InfoRow>
              <InfoRow label="备份大小">
                {health?.backup.sizeBytes != null
                  ? formatBytes(health.backup.sizeBytes)
                  : '—'}
              </InfoRow>
              <InfoRow label="MinIO 镜像">
                {health?.backup.minioMirrored === true ? (
                  <Tag color="blue">已镜像</Tag>
                ) : health?.backup.minioMirrored === false ? (
                  <Tag>未开启镜像</Tag>
                ) : null}
              </InfoRow>
              <InfoRow label="cron 心跳">
                {health?.cronHeartbeat?.lastStartedAt
                  ? formatDateTime(health.cronHeartbeat.lastStartedAt)
                  : '—'}
              </InfoRow>
              {health?.disk.error || health?.backup.error ? (
                <div
                  style={{ color: '#cf1322', fontSize: 12, marginTop: 4, overflowWrap: 'anywhere' }}
                >
                  {health.disk.error || health.backup.error}
                </div>
              ) : null}
            </Card>
          </Col>
        </Row>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <Space wrap>
          {canRun ? (
            <Popconfirm
              title="确认执行全部到期任务？"
              description="将依次执行当前所有满足间隔条件的到期任务，耗时可能较长。"
              okText="确认执行"
              cancelText="取消"
              onConfirm={() => runJob('all')}
            >
              <Button
                type="primary"
                disabled={!canRun || runningJobCode !== null}
                loading={runningJobCode === 'all'}
              >
                执行全部到期任务
              </Button>
            </Popconfirm>
          ) : null}
          <Button onClick={() => void handleRefresh()} loading={refreshing}>
            刷新
          </Button>
        </Space>
        <span style={{ color: 'rgba(0, 0, 0, 0.45)', fontSize: 12, lineHeight: '32px' }}>
          最近检查：{health?.checkedAt ? formatDateTime(health.checkedAt) : '—'}
          {healthLoading ? '（刷新中…）' : ''}
        </span>
      </div>

      <Table<JobOverviewView>
        rowKey="code"
        size="small"
        columns={jobsColumns}
        dataSource={jobs}
        loading={jobsLoading}
        pagination={false}
        scroll={{ x: 1100 }}
      />
    </div>
  );

  const runsTabContent = (
    <div style={{ minWidth: 0 }}>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="筛选任务"
          style={{ minWidth: 160 }}
          value={draftJobName || undefined}
          onChange={(v) => setDraftJobName(v ?? '')}
          options={jobOptions}
        />
        <Select
          allowClear
          placeholder="筛选状态"
          style={{ minWidth: 160 }}
          value={draftStatus || undefined}
          onChange={(v) => setDraftStatus(v ?? '')}
          options={STATUS_OPTIONS}
        />
        <Select
          allowClear
          placeholder="触发方式"
          style={{ minWidth: 160 }}
          value={draftTriggerType || undefined}
          onChange={(v) => setDraftTriggerType(v ?? '')}
          options={TRIGGER_TYPE_OPTIONS}
        />
        <Button type="primary" onClick={handleSearchRuns} loading={runsLoading}>
          查询
        </Button>
        <Button onClick={() => void handleRefresh()} loading={refreshing}>
          刷新
        </Button>
      </Space>

      <Table<JobRunRowView>
        rowKey="id"
        size="small"
        columns={runsColumns}
        dataSource={runs}
        loading={runsLoading}
        scroll={{ x: 1100 }}
        pagination={{
          current: page,
          pageSize,
          total: runsTotal,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (t) => `共 ${t} 条`,
          onChange: (p, ps) => {
            setPage(p);
            setPageSize(ps);
          },
        }}
        expandable={{ expandedRowRender: renderRunExpand }}
      />
    </div>
  );

  return (
    <div style={{ minWidth: 0 }}>
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/system?tab=${k}`)}
        destroyOnHidden
        items={[
          { key: 'jobs', label: '定时任务', children: jobsTabContent },
          { key: 'runs', label: '运行记录', children: runsTabContent },
        ]}
      />

      <Drawer
        title={historyJobCode ? `${historyJobCode} - 执行历史` : '执行历史'}
        size={620}
        open={historyJobCode !== null}
        onClose={closeHistory}
        destroyOnHidden
      >
        {historyJobNameText ? (
          <div style={{ color: 'rgba(0, 0, 0, 0.45)', marginBottom: 12, fontSize: 13 }}>
            任务名称：{historyJobNameText}
          </div>
        ) : null}
        <Table<JobRunRowView>
          rowKey="id"
          size="small"
          columns={historyColumns}
          dataSource={historyRuns}
          loading={historyLoading}
          pagination={false}
          scroll={{ x: 560 }}
          expandable={{ expandedRowRender: renderRunExpand }}
        />
      </Drawer>
    </div>
  );
}
