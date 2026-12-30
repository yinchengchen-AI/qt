'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import {
  App as AntdApp,
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Progress,
  Row,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { Dayjs } from 'dayjs';
import { AI_FEATURE_LABELS, aiFeatureLabel } from '@/lib/shared/ai-feature';
import { downloadExcel } from '@/lib/client/excel-client';
import { formatDateTime } from '@/lib/shared/format';
import { resolvePresetRange, type OverviewPreset } from '@/lib/shared/ai-overview-range';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';

const ColumnChart = dynamic(() => import('@ant-design/charts').then((m) => m.Column), { ssr: false });

type UsageTaskSummary = {
  id: string;
  status: string;
  kind: string;
  stage: string | null;
  entityType: string | null;
  entityId: string | null;
};

type UsageRow = {
  id: string;
  feature: string;
  userId: string;
  userName: string;
  userEmployeeNo: string;
  model: string;
  requestedModel: string | null;
  cacheHit: boolean;
  promptTokens: number;
  completionTokens: number;
  promptCacheHitTokens: number;
  reasoningTokens: number;
  billedPages: number;
  feedback: string | null;
  feedbackAt?: string | null;
  costEstimate: number | null;
  latencyMs: number;
  status: 'SUCCESS' | 'FAILURE';
  errorMessage: string | null;
  requestId: string | null;
  createdAt: string;
  task?: UsageTaskSummary | null;
};

type UsageSummary = {
  totalCalls: number;
  cacheHitCount: number;
  cacheHitRate: number;
  failureCount: number;
  promptTokens: number;
  completionTokens: number;
  costEstimate: number;
  avgLatencyMs: number;
  billedPages: number;
  promptCacheHitTokens: number;
  nonCacheSuccessRate: number;
  helpfulCount: number;
  inaccurateCount: number;
};

type UsageTrendPoint = {
  date: string;
  callCount: number;
  successCount: number;
  cacheHitCount: number;
  costEstimate: number;
  tokens: number;
};

type UsageBreakdownItem = {
  key: string;
  label: string;
  callCount: number;
  successRate: number;
  cacheHitRate: number;
  tokens: number;
  costEstimate: number;
  costShare: number;
  avgLatencyMs: number;
  helpfulCount: number;
  inaccurateCount: number;
};

type UsageBudget = {
  monthlyBudgetUsd: number | null;
  usedUsd: number;
  percent: number | null;
  mode: 'WARN' | 'BLOCK';
  warnPercent: number;
  blockedCountThisMonth: number;
};

type DashboardResp = {
  list: UsageRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: UsageSummary;
  trend: UsageTrendPoint[];
  byFeature: UsageBreakdownItem[];
  byUser: UsageBreakdownItem[];
  byModel: UsageBreakdownItem[];
  budget: UsageBudget;
  partialDetailNote: string | null;
};

type StatusFilter = '' | 'SUCCESS' | 'FAILURE';
type CacheHitFilter = '' | 'true' | 'false';
type FeedbackFilter = '' | 'HELPFUL' | 'INACCURATE';
type Metric = 'cost' | 'calls' | 'tokens';
type Dimension = 'feature' | 'user' | 'model';

type UsageQueryFilters = {
  preset: string;
  customRange: [Dayjs, Dayjs] | null;
  feature?: string;
  model?: string;
  userId?: string;
  userKeyword: string;
  status: StatusFilter;
  cacheHit: CacheHitFilter;
  feedback: FeedbackFilter;
  page?: number;
  pageSize?: number;
};

const PRESET_OPTIONS: Array<{ value: OverviewPreset; label: string }> = [
  { value: 'month', label: '本月' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '近7天' },
  { value: '30d', label: '近30天' },
  { value: '6m', label: '近6个月' },
  { value: '1y', label: '近1年' },
];

const FEATURE_OPTIONS = Object.entries(AI_FEATURE_LABELS).map(([value, label]) => ({ value, label }));

function buildUsageQueryString(filters: UsageQueryFilters, includePage = true): string {
  const params = new URLSearchParams();
  const { from, to } = filters.customRange
    ? {
        from: filters.customRange[0].startOf('day').toDate(),
        to: filters.customRange[1].endOf('day').toDate(),
      }
    : resolvePresetRange(filters.preset);

  params.set('from', from.toISOString());
  params.set('to', to.toISOString());
  if (filters.feature) params.set('feature', filters.feature);
  if (filters.model) params.set('model', filters.model);
  if (filters.userId) params.set('userId', filters.userId);
  if (filters.userKeyword.trim()) params.set('userKeyword', filters.userKeyword.trim());
  if (filters.status) params.set('status', filters.status);
  if (filters.cacheHit) params.set('cacheHit', filters.cacheHit);
  if (filters.feedback) params.set('feedback', filters.feedback);
  if (includePage) {
    params.set('page', String(filters.page ?? 1));
    params.set('pageSize', String(filters.pageSize ?? 20));
  }
  return params.toString();
}

function taskKindLabel(kind: string): string {
  if (kind === 'CONTRACT_PREFILL') return '合同预填';
  if (kind === 'CONTRACT_REVIEW') return '合同研判';
  return kind;
}

function taskStatusMeta(status: string): { color: string; label: string } {
  switch (status) {
    case 'PENDING':
      return { color: 'default', label: '排队中' };
    case 'RUNNING':
      return { color: 'processing', label: '执行中' };
    case 'SUCCEEDED':
      return { color: 'success', label: '已成功' };
    case 'FAILED':
      return { color: 'error', label: '已失败' };
    default:
      return { color: 'default', label: status };
  }
}

function renderFeedbackTag(feedback: string | null) {
  if (feedback === 'HELPFUL') {
    return <Tag color="green" style={{ marginInlineEnd: 0 }}>有用</Tag>;
  }
  if (feedback === 'INACCURATE') {
    return <Tag color="orange" style={{ marginInlineEnd: 0 }}>不准确</Tag>;
  }
  return '—';
}

function renderStatusTag(row: UsageRow) {
  const tag = (
    <Tag color={row.status === 'SUCCESS' ? 'green' : 'red'} style={{ marginInlineEnd: 0 }}>
      {row.status === 'SUCCESS' ? '成功' : '失败'}
    </Tag>
  );
  return row.status === 'FAILURE' && row.errorMessage ? (
    <Tooltip
      title={
        <div style={{ maxWidth: 360, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {row.errorMessage}
        </div>
      }
    >
      {tag}
    </Tooltip>
  ) : (
    tag
  );
}

export function AiUsageOverviewTab() {
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canExport = (session?.user?.permissions ?? []).some(
    (p) => p.resource === RESOURCE.AI_USAGE && p.actions.includes(ACTION.EXPORT),
  );

  const [preset, setPreset] = useState<OverviewPreset>('month');
  const [customRange, setCustomRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [feature, setFeature] = useState<string | undefined>(undefined);
  const [model, setModel] = useState<string | undefined>(undefined);
  const [userId, setUserId] = useState<string | undefined>(undefined);
  const [kwInput, setKwInput] = useState('');
  const [userKeyword, setUserKeyword] = useState('');
  const [status, setStatus] = useState<StatusFilter>('');
  const [cacheHit, setCacheHit] = useState<CacheHitFilter>('');
  const [feedback, setFeedback] = useState<FeedbackFilter>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [metric, setMetric] = useState<Metric>('cost');
  const [dim, setDim] = useState<Dimension>('feature');
  const [detail, setDetail] = useState<DashboardResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [selectedRow, setSelectedRow] = useState<UsageRow | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    const query = buildUsageQueryString(
      {
        preset,
        customRange,
        feature,
        model,
        userId,
        userKeyword,
        status,
        cacheHit,
        feedback,
        page,
        pageSize,
      },
      true,
    );
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/ai-usage?${query}`, { credentials: 'include' });
      const j = (await res.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: DashboardResp;
      } | null;
      if (seq !== requestSeqRef.current) return;
      if (res.ok && j?.code === 0 && j.data) {
        setDetail(j.data);
      } else {
        message.error(j?.message || `加载失败 (${res.status})`);
      }
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      message.error(e instanceof Error && e.message ? e.message : '加载失败');
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [preset, customRange, feature, model, userId, userKeyword, status, cacheHit, feedback, page, pageSize, message]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [
    preset,
    customRange,
    feature,
    model,
    userId,
    userKeyword,
    status,
    cacheHit,
    feedback,
    page,
    pageSize,
    load,
  ]);

  const handleExport = useCallback(async () => {
    const query = buildUsageQueryString(
      {
        preset,
        customRange,
        feature,
        model,
        userId,
        userKeyword,
        status,
        cacheHit,
        feedback,
      },
      false,
    );
    setExporting(true);
    try {
      await downloadExcel(`/api/admin/ai-usage/export?${query}`, 'AI用量明细.xlsx');
    } catch (e) {
      message.error(e instanceof Error && e.message ? e.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }, [preset, customRange, feature, model, userId, userKeyword, status, cacheHit, feedback, message]);

  const handleReset = () => {
    setCustomRange(null);
    setPreset('month');
    setFeature(undefined);
    setModel(undefined);
    setUserId(undefined);
    setKwInput('');
    setUserKeyword('');
    setStatus('');
    setCacheHit('');
    setFeedback('');
    setPage(1);
    setPageSize(20);
  };

  const handleBreakdownFilter = useCallback(
    (item: UsageBreakdownItem) => {
      if (dim === 'feature') {
        setFeature(item.key);
      } else if (dim === 'model') {
        setModel(item.key);
      } else {
        setUserId(item.key);
        setUserKeyword('');
        setKwInput('');
      }
      setPage(1);
    },
    [dim],
  );

  const breakdownColumns = useMemo<ColumnsType<UsageBreakdownItem>>(
    () => [
      {
        title: '名称',
        dataIndex: 'label',
        width: 170,
        render: (_, item) => (
          <Typography.Text ellipsis={{ tooltip: item.label }} style={{ maxWidth: 150 }}>
            {item.label}
          </Typography.Text>
        ),
      },
      { title: '调用', dataIndex: 'callCount', width: 90, align: 'right' },
      {
        title: '成功率',
        dataIndex: 'successRate',
        width: 100,
        align: 'right',
        render: (_, item) => `${item.successRate}%`,
      },
      {
        title: '缓存命中率',
        dataIndex: 'cacheHitRate',
        width: 110,
        align: 'right',
        render: (_, item) => `${item.cacheHitRate}%`,
      },
      {
        title: 'Token',
        dataIndex: 'tokens',
        width: 120,
        align: 'right',
        render: (_, item) => item.tokens.toLocaleString(),
      },
      {
        title: '成本',
        dataIndex: 'costEstimate',
        width: 120,
        align: 'right',
        render: (_, item) => `$${item.costEstimate.toFixed(4)}`,
      },
      {
        title: '占比',
        dataIndex: 'costShare',
        width: 150,
        render: (_, item) => (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Progress
              percent={Math.min(100, Math.max(0, item.costShare))}
              showInfo={false}
              strokeWidth={4}
              style={{ flex: 1, minWidth: 32, margin: 0 }}
            />
            <span style={{ whiteSpace: 'nowrap' }}>{item.costShare}%</span>
          </div>
        ),
      },
      {
        title: '平均耗时',
        dataIndex: 'avgLatencyMs',
        width: 110,
        align: 'right',
        render: (_, item) => `${item.avgLatencyMs} ms`,
      },
      {
        title: '反馈',
        key: 'feedback',
        width: 110,
        render: (_, item) => `${item.helpfulCount} / ${item.inaccurateCount}`,
      },
      {
        title: '操作',
        key: 'action',
        width: 100,
        fixed: 'right',
        render: (_, item) => (
          <Button type="link" size="small" onClick={() => handleBreakdownFilter(item)}>
            按此筛选
          </Button>
        ),
      },
    ],
    [handleBreakdownFilter],
  );

  const detailColumns = useMemo<ColumnsType<UsageRow>>(
    () => [
      {
        title: '时间',
        dataIndex: 'createdAt',
        width: 150,
        render: (_, row) => formatDateTime(row.createdAt),
      },
      {
        title: '功能',
        dataIndex: 'feature',
        width: 160,
        render: (_, row) => aiFeatureLabel(row.feature),
      },
      {
        title: '模型',
        dataIndex: 'model',
        width: 170,
        render: (_, row) => (
          <Typography.Text ellipsis={{ tooltip: row.model }} style={{ maxWidth: 150 }}>
            {row.model}
          </Typography.Text>
        ),
      },
      {
        title: '操作人',
        dataIndex: 'userName',
        width: 140,
        render: (_, row) => (
          <div style={{ maxWidth: 120, wordBreak: 'break-word' }}>
            <div>{row.userName || '—'}</div>
            {row.userEmployeeNo ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {row.userEmployeeNo}
              </Typography.Text>
            ) : null}
          </div>
        ),
      },
      {
        title: 'Token',
        key: 'tokens',
        width: 110,
        align: 'right',
        render: (_, row) => (
          <Tooltip title={`输入 ${row.promptTokens} / 输出 ${row.completionTokens}`}>
            <span>{(row.promptTokens + row.completionTokens).toLocaleString()}</span>
          </Tooltip>
        ),
      },
      {
        title: '缓存',
        dataIndex: 'cacheHit',
        width: 90,
        render: (_, row) => (
          <Tag color={row.cacheHit ? 'blue' : undefined} style={{ marginInlineEnd: 0 }}>
            {row.cacheHit ? '命中' : '未命中'}
          </Tag>
        ),
      },
      {
        title: '耗时',
        dataIndex: 'latencyMs',
        width: 100,
        align: 'right',
        render: (_, row) => `${row.latencyMs} ms`,
      },
      {
        title: '成本',
        dataIndex: 'costEstimate',
        width: 110,
        align: 'right',
        render: (_, row) => (row.costEstimate != null ? `$${row.costEstimate.toFixed(6)}` : '—'),
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: (_, row) => renderStatusTag(row),
      },
      {
        title: '反馈',
        dataIndex: 'feedback',
        width: 90,
        render: (_, row) => renderFeedbackTag(row.feedback),
      },
    ],
    [],
  );

  const summary = detail?.summary;
  const budget = detail?.budget;
  const failureRate = summary && summary.totalCalls > 0
    ? ((summary.failureCount / summary.totalCalls) * 100).toFixed(2)
    : '0.00';
  const budgetStrokeColor = budget?.percent != null
    ? budget.percent >= 100
      ? '#cf1322'
      : budget.percent >= budget.warnPercent
        ? '#fa8c16'
        : '#1677ff'
    : '#1677ff';
  const breakdownData = dim === 'feature'
    ? detail?.byFeature ?? []
    : dim === 'user'
      ? detail?.byUser ?? []
      : detail?.byModel ?? [];
  const taskStatus = selectedRow?.task ? taskStatusMeta(selectedRow.task.status) : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0, maxWidth: '100%' }}>
      {budget ? (
        <Card size="small" style={{ minWidth: 0, maxWidth: '100%' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Space wrap size={8}>
              <Typography.Title level={5} style={{ margin: 0 }}>
                本月 AI 预算（自然月累计）
              </Typography.Title>
              <Tag color={budget.mode === 'BLOCK' ? 'orange' : 'blue'} style={{ marginInlineEnd: 0 }}>
                {budget.mode === 'BLOCK' ? '硬拦截' : '仅告警'}
              </Tag>
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              本月已拦截 {budget.blockedCountThisMonth} 次
            </Typography.Text>
          </div>

          {budget.monthlyBudgetUsd !== null ? (
            <div style={{ marginTop: 12 }}>
              <Progress
                percent={Math.min(100, Math.max(0, budget.percent ?? 0))}
                strokeColor={budgetStrokeColor}
                format={() => `${budget.percent ?? 0}%`}
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  已用 ${budget.usedUsd.toFixed(4)} / 预算 ${budget.monthlyBudgetUsd.toFixed(4)}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  预警阈值 {budget.warnPercent}%
                </Typography.Text>
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 12 }}>
              <Typography.Text>
                本月已用估算成本 ${budget.usedUsd.toFixed(4)} · 未设置预算上限
              </Typography.Text>
            </div>
          )}

          {budget.percent !== null && budget.percent >= budget.warnPercent ? (
            <Alert
              type={budget.percent >= 100 ? 'error' : 'warning'}
              showIcon
              title={`本月预算使用已达 ${budget.percent}%，触及 ${budget.warnPercent}% 预警线`}
              description={
                <span>
                  {budget.mode === 'BLOCK'
                    ? budget.percent >= 100
                      ? '当前为硬拦截模式，本月预算已用尽，新的 AI 请求将被拦截。'
                      : '当前为硬拦截模式，本月预算用满 100% 后新的 AI 请求将被拦截。'
                    : '当前为仅告警模式，达到预警线或预算上限均只告警，不拦截 AI 调用。'}
                  <Link href="/admin/ai-usage?tab=policy" style={{ marginInlineStart: 8 }}>
                    前往 AI 策略调整
                  </Link>
                </span>
              }
              style={{ marginTop: 12, wordBreak: 'break-word' }}
            />
          ) : null}
        </Card>
      ) : null}

      <section style={{ minWidth: 0, maxWidth: '100%' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Space wrap size={[8, 8]} style={{ maxWidth: '100%' }}>
            <Select
              aria-label="时间预设"
              value={customRange ? undefined : preset}
              placeholder="自定义范围"
              options={PRESET_OPTIONS}
              onChange={(value: OverviewPreset) => {
                setCustomRange(null);
                setPreset(value);
                setPage(1);
              }}
              style={{ width: 132, maxWidth: '100%' }}
            />
            <DatePicker.RangePicker
              value={customRange}
              allowClear
              placeholder={['开始日期', '结束日期']}
              onChange={(v) => {
                if (v && v[0] && v[1]) {
                  setCustomRange([v[0], v[1]]);
                } else {
                  setCustomRange(null);
                }
                setPage(1);
              }}
              style={{ width: 250, maxWidth: '100%' }}
            />
            <Select
              aria-label="功能场景"
              value={feature}
              placeholder="全部功能"
              options={FEATURE_OPTIONS}
              allowClear
              showSearch
              optionFilterProp="label"
              onChange={(value: string | undefined) => {
                setFeature(value);
                setPage(1);
              }}
              style={{ width: 210, maxWidth: '100%' }}
            />
            <Input.Search
              aria-label="操作人"
              value={kwInput}
              placeholder="姓名 / 工号"
              allowClear
              maxLength={50}
              onChange={(e) => {
                const next = e.target.value;
                setKwInput(next);
                if (!next.trim() && userKeyword) {
                  setUserKeyword('');
                  setPage(1);
                }
              }}
              onSearch={(value) => {
                setUserKeyword(value.trim());
                setUserId(undefined);
                setPage(1);
              }}
              style={{ width: 200, maxWidth: '100%' }}
            />
            <Select
              aria-label="调用状态"
              value={status || undefined}
              placeholder="状态"
              allowClear
              options={[
                { value: 'SUCCESS', label: '成功' },
                { value: 'FAILURE', label: '失败' },
              ]}
              onChange={(value: StatusFilter | undefined) => {
                setStatus(value ?? '');
                setPage(1);
              }}
              style={{ width: 112, maxWidth: '100%' }}
            />
            <Select
              aria-label="缓存命中"
              value={cacheHit || undefined}
              placeholder="缓存"
              allowClear
              options={[
                { value: 'true', label: '命中缓存' },
                { value: 'false', label: '未命中' },
              ]}
              onChange={(value: CacheHitFilter | undefined) => {
                setCacheHit(value ?? '');
                setPage(1);
              }}
              style={{ width: 126, maxWidth: '100%' }}
            />
            <Select
              aria-label="用户反馈"
              value={feedback || undefined}
              placeholder="反馈"
              allowClear
              options={[
                { value: 'HELPFUL', label: '有用' },
                { value: 'INACCURATE', label: '不准确' },
              ]}
              onChange={(value: FeedbackFilter | undefined) => {
                setFeedback(value ?? '');
                setPage(1);
              }}
              style={{ width: 120, maxWidth: '100%' }}
            />
            <Button icon={<ReloadOutlined />} onClick={handleReset}>
              重置
            </Button>
          </Space>
          {canExport ? (
            <div style={{ marginInlineStart: 'auto' }}>
              <Button
                icon={<DownloadOutlined />}
                loading={exporting}
                onClick={() => void handleExport()}
              >
                导出明细
              </Button>
            </div>
          ) : null}
        </div>

        {model || userId ? (
          <div style={{ marginTop: 10, minWidth: 0 }}>
            <Space wrap size={8}>
              {model ? (
                <Tag
                  closable
                  onClose={(e) => {
                    e.preventDefault();
                    setModel(undefined);
                    setPage(1);
                  }}
                  style={{ maxWidth: '100%', marginInlineEnd: 0 }}
                >
                  <Typography.Text ellipsis style={{ maxWidth: 200 }}>
                    {`模型: ${model}`}
                  </Typography.Text>
                </Tag>
              ) : null}
              {userId ? (
                <Tag
                  closable
                  onClose={(e) => {
                    e.preventDefault();
                    setUserId(undefined);
                    setPage(1);
                  }}
                  style={{ maxWidth: '100%', marginInlineEnd: 0 }}
                >
                  <Typography.Text ellipsis style={{ maxWidth: 200 }}>
                    {`操作人: ${userId}`}
                  </Typography.Text>
                </Tag>
              ) : null}
            </Space>
          </div>
        ) : null}
      </section>

      <Row gutter={[12, 12]}>
        <Col xs={12} md={8} xl={4} style={{ minWidth: 0 }}>
          <Card size="small" title="总调用" style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3 }}>
              {summary ? summary.totalCalls.toLocaleString() : '—'}
            </div>
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4} style={{ minWidth: 0 }}>
          <Card size="small" title="缓存命中率" style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3 }}>
              {summary ? `${summary.cacheHitRate}%` : '—'}
            </div>
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4} style={{ minWidth: 0 }}>
          <Card size="small" title="Token 合计" style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
              {summary ? (summary.promptTokens + summary.completionTokens).toLocaleString() : '—'}
            </div>
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4} style={{ minWidth: 0 }}>
          <Card size="small" title="估算成本 USD" style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
              {summary ? `$${summary.costEstimate.toFixed(4)}` : '—'}
            </div>
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4} style={{ minWidth: 0 }}>
          <Card size="small" title="失败数" style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3 }}>
              {summary ? summary.failureCount.toLocaleString() : '—'}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              失败率 {summary ? failureRate : '—'}{summary ? '%' : ''}
            </Typography.Text>
          </Card>
        </Col>
        <Col xs={12} md={8} xl={4} style={{ minWidth: 0 }}>
          <Card size="small" title="平均耗时" style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3 }}>
              {summary && summary.totalCalls > 0 ? `${summary.avgLatencyMs} ms` : '—'}
            </div>
          </Card>
        </Col>
      </Row>

      <section style={{ minWidth: 0, maxWidth: '100%' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            用量与成本趋势
          </Typography.Title>
          <Segmented
            value={metric}
            options={[
              { value: 'cost', label: '估算成本' },
              { value: 'calls', label: '调用次数' },
              { value: 'tokens', label: 'Token 量' },
            ]}
            onChange={(value) => setMetric(value as Metric)}
          />
        </div>
        <div style={{ width: '100%', overflow: 'hidden', minWidth: 0 }}>
          {detail && detail.trend.length > 0 ? (
            <ColumnChart
              data={detail.trend}
              xField="date"
              yField={metric === 'cost' ? 'costEstimate' : metric === 'calls' ? 'callCount' : 'tokens'}
              height={280}
              autoFit
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无趋势数据" />
          )}
        </div>
      </section>

      <section style={{ minWidth: 0, maxWidth: '100%' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            用量分摊
          </Typography.Title>
          <Segmented
            value={dim}
            options={[
              { value: 'feature', label: '按功能' },
              { value: 'user', label: '按操作人' },
              { value: 'model', label: '按模型' },
            ]}
            onChange={(value) => setDim(value as Dimension)}
          />
        </div>
        <Table<UsageBreakdownItem>
          size="small"
          rowKey="key"
          columns={breakdownColumns}
          dataSource={breakdownData}
          loading={loading}
          pagination={false}
          scroll={{ x: 960 }}
        />
      </section>

      <section style={{ minWidth: 0, maxWidth: '100%' }}>
        <Typography.Title level={5} style={{ marginTop: 0 }}>
          调用明细
        </Typography.Title>
        {detail?.partialDetailNote ? (
          <Alert
            type="warning"
            showIcon
            title={detail.partialDetailNote}
            style={{ marginBottom: 12, wordBreak: 'break-word' }}
          />
        ) : null}
        <Table<UsageRow>
          size="small"
          rowKey="id"
          columns={detailColumns}
          dataSource={detail?.list ?? []}
          loading={loading}
          scroll={{ x: 1100 }}
          onRow={(row) => ({
            onClick: () => setSelectedRow(row),
            style: { cursor: 'pointer' },
          })}
          pagination={{
            current: page,
            pageSize,
            total: detail?.total ?? 0,
            showSizeChanger: true,
            showTotal: (total) => `共 ${total} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      </section>

      <Drawer
        title="调用详情"
        open={selectedRow !== null}
        onClose={() => setSelectedRow(null)}
        size={640}
      >
        {selectedRow ? (
          <>
            <Descriptions
              bordered
              size="small"
              column={1}
              styles={{ content: { wordBreak: 'break-word', overflowWrap: 'anywhere' } }}
              items={[
                { key: 'createdAt', label: '时间', children: formatDateTime(selectedRow.createdAt) },
                {
                  key: 'feature',
                  label: '功能',
                  children: `${aiFeatureLabel(selectedRow.feature)} (${selectedRow.feature})`,
                },
                { key: 'model', label: '模型 model', children: selectedRow.model || '—' },
                { key: 'requestedModel', label: '请求模型 requestedModel', children: selectedRow.requestedModel ?? '—' },
                { key: 'promptTokens', label: '输入 Tokens', children: selectedRow.promptTokens.toLocaleString() },
                { key: 'completionTokens', label: '输出 Tokens', children: selectedRow.completionTokens.toLocaleString() },
                { key: 'promptCacheHitTokens', label: '缓存命中 Tokens', children: selectedRow.promptCacheHitTokens.toLocaleString() },
                { key: 'reasoningTokens', label: '推理 Tokens', children: selectedRow.reasoningTokens.toLocaleString() },
                { key: 'billedPages', label: '计费页数 billedPages', children: selectedRow.billedPages },
                {
                  key: 'costEstimate',
                  label: '估算成本 costEstimate',
                  children: selectedRow.costEstimate != null ? `$${selectedRow.costEstimate.toFixed(6)}` : '—',
                },
                { key: 'latencyMs', label: '耗时 latencyMs', children: `${selectedRow.latencyMs} ms` },
                {
                  key: 'requestId',
                  label: '请求 ID requestId',
                  children: selectedRow.requestId ? (
                    <Typography.Text copyable style={{ wordBreak: 'break-all' }}>
                      {selectedRow.requestId}
                    </Typography.Text>
                  ) : (
                    '—'
                  ),
                },
                {
                  key: 'cacheHit',
                  label: '缓存命中 cacheHit',
                  children: selectedRow.cacheHit ? '是（命中）' : '否（未命中）',
                },
                { key: 'status', label: '状态 status', children: renderStatusTag(selectedRow) },
                {
                  key: 'feedback',
                  label: '反馈 feedback',
                  children: selectedRow.feedback
                    ? (
                        <Space size={6}>
                          {renderFeedbackTag(selectedRow.feedback)}
                          <span>{selectedRow.feedback}</span>
                        </Space>
                      )
                    : '—',
                },
                {
                  key: 'feedbackAt',
                  label: '反馈时间 feedbackAt',
                  children: selectedRow.feedbackAt ? formatDateTime(selectedRow.feedbackAt) : '—',
                },
                {
                  key: 'user',
                  label: '操作人',
                  children: `${selectedRow.userName || '—'}${selectedRow.userEmployeeNo ? ` (${selectedRow.userEmployeeNo})` : ''}`,
                },
                { key: 'userId', label: '操作人 ID userId', children: selectedRow.userId || '—' },
                {
                  key: 'id',
                  label: '日志 ID',
                  children: <Typography.Text copyable>{selectedRow.id}</Typography.Text>,
                },
              ]}
            />

            {selectedRow.errorMessage ? (
              <section style={{ marginTop: 16, minWidth: 0 }}>
                <Typography.Title level={5}>错误信息</Typography.Title>
                <Typography.Paragraph
                  copyable
                  style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 0 }}
                >
                  {selectedRow.errorMessage}
                </Typography.Paragraph>
              </section>
            ) : null}

            {selectedRow.task ? (
              <section style={{ marginTop: 16, minWidth: 0 }}>
                <Typography.Title level={5}>关联任务</Typography.Title>
                <Descriptions
                  bordered
                  size="small"
                  column={1}
                  styles={{ content: { wordBreak: 'break-word', overflowWrap: 'anywhere' } }}
                  items={[
                    {
                      key: 'taskId',
                      label: '任务 ID',
                      children: <Typography.Text copyable>{selectedRow.task.id}</Typography.Text>,
                    },
                    {
                      key: 'taskStatus',
                      label: '任务状态',
                      children: taskStatus ? (
                        <Tag color={taskStatus.color} style={{ marginInlineEnd: 0 }}>
                          {taskStatus.label}
                        </Tag>
                      ) : selectedRow.task.status,
                    },
                    {
                      key: 'taskKind',
                      label: '任务类型',
                      children: taskKindLabel(selectedRow.task.kind),
                    },
                    {
                      key: 'taskStage',
                      label: '当前阶段 stage',
                      children: selectedRow.task.stage ?? '—',
                    },
                  ]}
                />
                <Space wrap size={16} style={{ marginTop: 12 }}>
                  <Link href="/admin/ai-usage?tab=tasks">前往任务队列</Link>
                  {selectedRow.task.entityType === 'Contract' && selectedRow.task.entityId ? (
                    <Link href={`/contracts/${selectedRow.task.entityId}`}>查看关联合同</Link>
                  ) : null}
                </Space>
              </section>
            ) : null}
          </>
        ) : null}
      </Drawer>
    </div>
  );
}
