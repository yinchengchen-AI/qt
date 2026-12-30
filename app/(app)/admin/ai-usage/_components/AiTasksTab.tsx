'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import {
  App as AntdApp,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Flex,
  Input,
  Popconfirm,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { ReloadOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { formatDateTime } from '@/lib/shared/format';
import { formatDurationMs } from '@/lib/shared/format-duration';
import { businessDateParts, businessDayStart } from '@/lib/shared/business-date';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { AI_TASK_KIND_LABELS, aiTaskStatusMeta } from '@/lib/shared/ai-task-labels';

type BucketFilter = 'pendingNow' | 'pendingRetry';

interface AiTaskCounts {
  pendingNow: number;
  pendingRetry: number;
  running: number;
  stalled: number;
  failedToday: number;
  succeededToday: number;
}

interface AiTaskRow {
  id: string;
  kind: string;
  status: string;
  stage: string | null;
  requestedById: string;
  entityType: string | null;
  entityId: string | null;
  attachmentId: string | null;
  mode: string | null;
  attemptCount: number;
  maxAttempts: number;
  runAfter: string;
  leaseUntil: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  usageLogId: string | null;
  createdAt: string;
  updatedAt: string;
  userName: string;
  userEmployeeNo: string;
  contractNo: string | null;
  contractId: string | null;
  contractTitle: string | null;
  durationMs: number | null;
  isStalled: boolean;
}

interface ListResponseData {
  list: AiTaskRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: AiTaskCounts;
}

const STATUS_OPTIONS = [
  { value: 'PENDING', label: '排队中' },
  { value: 'RUNNING', label: '执行中' },
  { value: 'SUCCEEDED', label: '已成功' },
  { value: 'FAILED', label: '已失败' },
  { value: 'STALLED', label: '疑似悬挂' },
];

const KIND_OPTIONS = [
  { value: 'CONTRACT_PREFILL', label: '合同预填' },
  { value: 'CONTRACT_REVIEW', label: '合同研判' },
];

function todayStartIso(): string {
  const p = businessDateParts(new Date());
  return businessDayStart(p.year, p.month, p.day).toISOString();
}

function formatNullableDateTime(value: string | null): string {
  return value ? formatDateTime(value) : '—';
}

export function AiTasksTab() {
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canUpdate = (session?.user?.permissions ?? []).some(
    (p) => p.resource === RESOURCE.AI_USAGE && p.actions.includes(ACTION.UPDATE),
  );

  const [counts, setCounts] = useState<AiTaskCounts | null>(null);
  const [rows, setRows] = useState<AiTaskRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [bucketFilter, setBucketFilter] = useState<BucketFilter | undefined>(undefined);
  const [fromFilter, setFromFilter] = useState<string | undefined>(undefined);
  const [kindFilter, setKindFilter] = useState<string | undefined>(undefined);
  const [keyword, setKeyword] = useState('');
  const [kwInput, setKwInput] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedRow, setSelectedRow] = useState<AiTaskRow | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [waking, setWaking] = useState(false);

  const reqSeqRef = useRef(0);
  const loadRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});

  const load = useCallback(
    async (silent = false) => {
      const seq = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const qs = new URLSearchParams();
        qs.set('page', String(page));
        qs.set('pageSize', String(pageSize));
        if (statusFilter) qs.set('status', statusFilter);
        if (bucketFilter) qs.set('bucket', bucketFilter);
        if (kindFilter) qs.set('kind', kindFilter);
        if (keyword.trim()) qs.set('keyword', keyword.trim());
        if (fromFilter) qs.set('from', fromFilter);

        const res = await fetch(`/api/admin/ai-tasks?${qs.toString()}`, {
          credentials: 'include',
        });
        const j = await res.json();
        if (seq !== reqSeqRef.current) return;
        if (j.code !== 0) {
          if (!silent) message.error(j.message || '加载任务失败');
          return;
        }
        const data = j.data as ListResponseData;
        setRows(data.list ?? []);
        setTotal(data.total ?? 0);
        setCounts(data.counts ?? null);
      } catch {
        if (seq === reqSeqRef.current && !silent) {
          message.error('加载任务失败');
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [page, pageSize, statusFilter, bucketFilter, kindFilter, keyword, fromFilter, message],
  );

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  const shouldPoll = Boolean(counts && (counts.running > 0 || counts.pendingNow > 0));
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = setInterval(() => {
      void loadRef.current(true);
    }, 4000);
    return () => clearInterval(timer);
  }, [shouldPoll]);

  const applyCardFilter = useCallback(
    (next: { status?: string; bucket?: BucketFilter; from?: string }) => {
      setStatusFilter(next.status ?? '');
      setBucketFilter(next.bucket);
      setFromFilter(next.from);
      setKindFilter(undefined);
      setKeyword('');
      setKwInput('');
      setPage(1);
    },
    [],
  );

  const handleReset = useCallback(() => {
    setStatusFilter('');
    setBucketFilter(undefined);
    setFromFilter(undefined);
    setKindFilter(undefined);
    setKeyword('');
    setKwInput('');
    setPage(1);
  }, []);

  const retry = useCallback(
    async (id: string) => {
      if (retryingId === id) return;
      setRetryingId(id);
      try {
        const res = await fetch(`/api/admin/ai-tasks/${encodeURIComponent(id)}/retry`, {
          method: 'POST',
          credentials: 'include',
        });
        const j = await res.json();
        if (j.code === 0) {
          message.success('已重新加入队列');
          await loadRef.current(true);
        } else {
          message.error(j.message || '重试失败');
        }
      } catch {
        message.error('重试失败');
      } finally {
        setRetryingId(null);
      }
    },
    [message, retryingId],
  );

  const wake = useCallback(async () => {
    if (waking) return;
    setWaking(true);
    try {
      const res = await fetch('/api/admin/ai-tasks/wake', {
        method: 'POST',
        credentials: 'include',
      });
      const j = await res.json();
      if (j.code === 0) {
        if (j.data?.alreadyRunning) {
          message.info('队列正在处理中，无需重复唤醒');
        } else {
          message.success(`已唤醒队列，本次启动处理 ${j.data.started} 个任务`);
        }
        await loadRef.current(true);
      } else {
        message.error(j.message || '唤醒失败');
      }
    } catch {
      message.error('唤醒失败');
    } finally {
      setWaking(false);
    }
  }, [message, waking]);

  const statCards: Array<{
    key: string;
    title: string;
    value: number | undefined;
    note?: string;
    active: boolean;
    onClick: () => void;
  }> = [
    {
      key: 'pendingNow',
      title: '立即待跑',
      value: counts?.pendingNow,
      active: bucketFilter === 'pendingNow',
      onClick: () => applyCardFilter({ bucket: 'pendingNow' }),
    },
    {
      key: 'pendingRetry',
      title: '退避待重试',
      value: counts?.pendingRetry,
      active: bucketFilter === 'pendingRetry',
      onClick: () => applyCardFilter({ bucket: 'pendingRetry' }),
    },
    {
      key: 'running',
      title: '执行中',
      value: counts?.running,
      note: '含疑似悬挂',
      active: statusFilter === 'RUNNING' && !bucketFilter,
      onClick: () => applyCardFilter({ status: 'RUNNING' }),
    },
    {
      key: 'stalled',
      title: '疑似悬挂',
      value: counts?.stalled,
      active: statusFilter === 'STALLED',
      onClick: () => applyCardFilter({ status: 'STALLED' }),
    },
    {
      key: 'succeededToday',
      title: '今日成功',
      value: counts?.succeededToday,
      active: statusFilter === 'SUCCEEDED' && Boolean(fromFilter),
      onClick: () => applyCardFilter({ status: 'SUCCEEDED', from: todayStartIso() }),
    },
    {
      key: 'failedToday',
      title: '今日失败',
      value: counts?.failedToday,
      active: statusFilter === 'FAILED' && Boolean(fromFilter),
      onClick: () => applyCardFilter({ status: 'FAILED', from: todayStartIso() }),
    },
  ];

  const columns: ColumnsType<AiTaskRow> = [
    {
      title: '类型',
      dataIndex: 'kind',
      width: 105,
      render: (_, r) => <Tag color="blue">{AI_TASK_KIND_LABELS[r.kind] ?? r.kind}</Tag>,
    },
    {
      title: '状态与阶段',
      key: 'status',
      width: 160,
      render: (_, r) => {
        const meta = aiTaskStatusMeta(r.status);
        return (
          <div>
            <Space size={4} wrap>
              <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                {meta.text}
              </Tag>
              {r.isStalled ? (
                <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                  疑似悬挂
                </Tag>
              ) : null}
            </Space>
            {r.stage ? (
              <div style={{ fontSize: 12, color: 'var(--qt-text-faint)', marginTop: 4 }}>
                {r.stage}
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '发起人',
      key: 'user',
      width: 125,
      render: (_, r) => (
        <div>
          <div>{r.userName || '—'}</div>
          {r.userEmployeeNo ? (
            <div style={{ fontSize: 12, color: 'var(--qt-text-faint)' }}>{r.userEmployeeNo}</div>
          ) : null}
        </div>
      ),
    },
    {
      title: '关联对象',
      key: 'contract',
      width: 165,
      render: (_, r) => {
        if (r.contractNo && r.contractId) {
          const link = (
            <Link
              href={`/contracts/${r.contractId}`}
              onClick={(e) => e.stopPropagation()}
            >
              {r.contractNo}
            </Link>
          );
          return r.contractTitle ? <Tooltip title={r.contractTitle}>{link}</Tooltip> : link;
        }
        if (r.contractNo) return r.contractNo;
        return r.entityId ? `附件/对象 ${r.entityId.slice(-6)}` : '—';
      },
    },
    {
      title: '尝试次数',
      key: 'attempts',
      width: 95,
      render: (_, r) => `${r.attemptCount} / ${r.maxAttempts}`,
    },
    {
      title: '下次运行',
      dataIndex: 'runAfter',
      width: 185,
      render: (_, r) => {
        const isBackoff =
          r.status === 'PENDING' &&
          Boolean(r.runAfter) &&
          new Date(r.runAfter).getTime() > Date.now();
        return (
          <div>
            <div>{r.runAfter ? formatDateTime(r.runAfter) : '—'}</div>
            {isBackoff ? (
              <div style={{ fontSize: 12, color: 'var(--qt-text-faint)' }}>
                退避等待后自动重试
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 95,
      render: (_, r) => formatDurationMs(r.durationMs),
    },
    {
      title: '错误信息',
      dataIndex: 'errorMessage',
      width: 190,
      render: (_, r) => {
        if (!r.errorCode && !r.errorMessage) return '—';
        return (
          <Space size={4} wrap>
            {r.errorCode ? <Tag color="red">{r.errorCode}</Tag> : null}
            {r.errorMessage ? (
              <Tooltip
                title={
                  <div style={{ maxWidth: 420, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {r.errorMessage}
                  </div>
                }
              >
                <Typography.Text ellipsis style={{ maxWidth: 150, fontSize: 12 }}>
                  {r.errorMessage}
                </Typography.Text>
              </Tooltip>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: '创建时间',
      dataIndex: 'createdAt',
      width: 160,
      render: (_, r) => formatDateTime(r.createdAt),
    },
    {
      title: '操作',
      key: 'actions',
      width: 90,
      render: (_, r) =>
        r.status === 'FAILED' && canUpdate ? (
          <span onClick={(e) => e.stopPropagation()}>
            <Popconfirm
              title="确认重新排队执行该失败任务？"
              onConfirm={(e) => {
                e?.stopPropagation();
                void retry(r.id);
              }}
              onCancel={(e) => {
                e?.stopPropagation();
              }}
            >
              <Button
                size="small"
                type="link"
                loading={retryingId === r.id}
                onClick={(e) => e.stopPropagation()}
              >
                重试
              </Button>
            </Popconfirm>
          </span>
        ) : null,
    },
  ];

  const selectedStatus = selectedRow ? aiTaskStatusMeta(selectedRow.status) : null;

  return (
    <Flex vertical gap={16} style={{ minWidth: 0 }}>
      <div>
        <Typography.Title level={5} style={{ marginTop: 0 }}>
          队列概览
        </Typography.Title>
        <Row gutter={[12, 12]}>
          {statCards.map((card) => (
            <Col key={card.key} xs={8} md={4} style={{ minWidth: 0 }}>
              <Card
                size="small"
                hoverable
                title={card.title}
                onClick={card.onClick}
                style={{
                  minWidth: 0,
                  height: '100%',
                  borderColor: card.active ? '#1677ff' : undefined,
                }}
              >
                <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.3 }}>
                  {card.value ?? '—'}
                </div>
                {card.note ? (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {card.note}
                  </Typography.Text>
                ) : null}
              </Card>
            </Col>
          ))}
        </Row>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          minWidth: 0,
        }}
      >
        <Space wrap size={[8, 8]} style={{ maxWidth: '100%' }}>
          <Select
            aria-label="任务类型"
            value={kindFilter}
            placeholder="全部类型"
            allowClear
            options={KIND_OPTIONS}
            onChange={(value: string | undefined) => {
              setKindFilter(value);
              setBucketFilter(undefined);
              setPage(1);
            }}
            style={{ width: 140, maxWidth: '100%' }}
          />
          <Select
            aria-label="任务状态"
            value={statusFilter || undefined}
            placeholder="全部状态"
            allowClear
            options={STATUS_OPTIONS}
            onChange={(value: string | undefined) => {
              setStatusFilter(value ?? '');
              setBucketFilter(undefined);
              setFromFilter(undefined);
              setPage(1);
            }}
            style={{ width: 140, maxWidth: '100%' }}
          />
          <Input.Search
            aria-label="任务关键词"
            value={kwInput}
            placeholder="搜合同号 / 合同标题"
            allowClear
            maxLength={100}
            onChange={(e) => {
              const next = e.target.value;
              setKwInput(next);
              if (!next.trim() && keyword) {
                setKeyword('');
                setBucketFilter(undefined);
                setPage(1);
              }
            }}
            onSearch={(value) => {
              setKeyword(value.trim());
              setBucketFilter(undefined);
              setPage(1);
            }}
            style={{ width: 220, maxWidth: '100%' }}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            刷新
          </Button>
          <Button onClick={handleReset}>重置</Button>
        </Space>
        {canUpdate ? (
          <div style={{ marginInlineStart: 'auto' }}>
            <Popconfirm
              title="确认立即唤醒队列处理待跑任务？"
              onConfirm={(e) => {
                e?.stopPropagation();
                void wake();
              }}
              onCancel={(e) => {
                e?.stopPropagation();
              }}
            >
              <Button
                type="primary"
                icon={<ThunderboltOutlined />}
                loading={waking}
                onClick={(e) => e.stopPropagation()}
              >
                立即唤醒队列处理
              </Button>
            </Popconfirm>
          </div>
        ) : null}
      </div>

      <section style={{ minWidth: 0, maxWidth: '100%' }}>
        <Table<AiTaskRow>
          size="small"
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          scroll={{ x: 1150 }}
          onRow={(r) => ({
            onClick: () => setSelectedRow(r),
            style: { cursor: 'pointer' },
          })}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 条`,
            onChange: (nextPage, nextPageSize) => {
              setPage(nextPage);
              setPageSize(nextPageSize);
            },
          }}
        />
      </section>

      <Drawer
        title="任务详情"
        open={selectedRow !== null}
        onClose={() => setSelectedRow(null)}
        size={620}
      >
        {selectedRow && selectedStatus ? (
          <Flex vertical gap={16} style={{ minWidth: 0 }}>
            <Descriptions
              bordered
              size="small"
              column={1}
              styles={{ content: { wordBreak: 'break-word', overflowWrap: 'anywhere' } }}
              items={[
                {
                  key: 'id',
                  label: '任务 ID',
                  children: (
                    <Typography.Text copyable style={{ wordBreak: 'break-all' }}>
                      {selectedRow.id}
                    </Typography.Text>
                  ),
                },
                {
                  key: 'kind',
                  label: '任务类型',
                  children: AI_TASK_KIND_LABELS[selectedRow.kind] ?? selectedRow.kind,
                },
                {
                  key: 'status',
                  label: '状态',
                  children: (
                    <Space size={4} wrap>
                      <Tag color={selectedStatus.color}>{selectedStatus.text}</Tag>
                      {selectedRow.isStalled ? <Tag color="orange">疑似悬挂</Tag> : null}
                    </Space>
                  ),
                },
                { key: 'stage', label: '当前阶段', children: selectedRow.stage ?? '—' },
                {
                  key: 'attempts',
                  label: '尝试次数',
                  children: `${selectedRow.attemptCount} / ${selectedRow.maxAttempts}`,
                },
                {
                  key: 'mode',
                  label: '执行模式',
                  children: selectedRow.mode ?? '—',
                },
                {
                  key: 'runAfter',
                  label: '下次运行时间',
                  children: formatDateTime(selectedRow.runAfter),
                },
                {
                  key: 'startedAt',
                  label: '开始时间',
                  children: formatNullableDateTime(selectedRow.startedAt),
                },
                {
                  key: 'finishedAt',
                  label: '完成时间',
                  children: formatNullableDateTime(selectedRow.finishedAt),
                },
                {
                  key: 'leaseUntil',
                  label: '租约到期时间',
                  children: formatNullableDateTime(selectedRow.leaseUntil),
                },
                {
                  key: 'createdAt',
                  label: '创建时间',
                  children: formatDateTime(selectedRow.createdAt),
                },
                {
                  key: 'updatedAt',
                  label: '更新时间',
                  children: formatDateTime(selectedRow.updatedAt),
                },
                {
                  key: 'durationMs',
                  label: '耗时',
                  children: formatDurationMs(selectedRow.durationMs),
                },
                {
                  key: 'user',
                  label: '发起人',
                  children: `${selectedRow.userName || '—'}${
                    selectedRow.userEmployeeNo ? ` (${selectedRow.userEmployeeNo})` : ''
                  }`,
                },
                {
                  key: 'requestedById',
                  label: '发起人 ID',
                  children: selectedRow.requestedById || '—',
                },
                {
                  key: 'entityId',
                  label: '业务对象 ID',
                  children: selectedRow.entityId
                    ? `${selectedRow.entityType ? `${selectedRow.entityType} / ` : ''}${selectedRow.entityId}`
                    : '—',
                },
                {
                  key: 'errorCode',
                  label: '错误码',
                  children: selectedRow.errorCode ? (
                    <Tag color="red">{selectedRow.errorCode}</Tag>
                  ) : (
                    '—'
                  ),
                },
                {
                  key: 'errorMessage',
                  label: '完整错误信息',
                  children: selectedRow.errorMessage ? (
                    <Typography.Paragraph
                      copyable
                      style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 0 }}
                    >
                      {selectedRow.errorMessage}
                    </Typography.Paragraph>
                  ) : (
                    '—'
                  ),
                },
              ]}
            />

            {selectedRow.contractId ? (
              <section style={{ minWidth: 0 }}>
                <Typography.Title level={5} style={{ marginTop: 0 }}>
                  关联合同
                </Typography.Title>
                <Space size={8} wrap>
                  <Link href={`/contracts/${selectedRow.contractId}`}>
                    {selectedRow.contractNo ?? selectedRow.contractId}
                  </Link>
                  {selectedRow.contractTitle ? (
                    <Typography.Text type="secondary">{selectedRow.contractTitle}</Typography.Text>
                  ) : null}
                </Space>
              </section>
            ) : null}
          </Flex>
        ) : null}
      </Drawer>
    </Flex>
  );
}
