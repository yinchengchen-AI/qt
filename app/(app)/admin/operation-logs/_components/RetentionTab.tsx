'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import {
  App as AntdApp,
  Alert,
  Button,
  Col,
  Popconfirm,
  Row,
  Space,
  Statistic,
  Table,
  Tooltip,
  Typography,
  type TableColumnsType,
} from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { formatDate, formatDateTime } from '@/lib/shared/format';
import { formatBytes } from '@/lib/shared/format-bytes';
import { downloadExcel } from '@/lib/client/excel-client';
import { ConfigScopePanel } from '@/components/system/config-scope-panel';

type RetentionOverview = {
  totalLogs: number;
  earliestAt: string | null;
  retentionYears: number;
  cutoff: string;
  purgeableCount: number;
  archiveBatchCount: number;
  archivedRecordsTotal: number;
};

type ArchiveBatchRow = {
  id: string;
  fromAt: string;
  toAt: string;
  recordCount: number;
  fileSize: number;
  bucket: string;
  objectKey: string;
  sha256: string | null;
  triggeredById: string | null;
  triggeredByName: string | null;
  jobRunId: string | null;
  createdAt: string;
};

type ArchiveJobRun = {
  status?: string;
  updated?: number;
  errorMessage?: string | null;
};

const STAT_CARD_STYLE = {
  border: '1px solid #f0f0f0',
  borderRadius: 6,
  padding: '12px 16px',
  background: '#fff',
  height: '100%',
} as const;

const SECTION_STYLE = {
  border: '1px solid #f0f0f0',
  borderRadius: 6,
  padding: 16,
  background: '#fff',
  minWidth: 0,
} as const;

function hasPermission(
  permissions: readonly { resource: string; actions: readonly string[] }[] | undefined,
  resource: string,
  action: string,
): boolean {
  return Boolean(permissions?.some((p) => p.resource === resource && p.actions.includes(action)));
}

export function RetentionTab() {
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canExport = hasPermission(session?.user.permissions, 'OPERATION_LOG', 'EXPORT');
  const canRun = hasPermission(session?.user.permissions, 'OPERATION_LOG', 'UPDATE');

  const [overview, setOverview] = useState<RetentionOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [batches, setBatches] = useState<{ list: ArchiveBatchRow[]; total: number }>({
    list: [],
    total: 0,
  });
  const [batchPage, setBatchPage] = useState(1);
  const [batchPageSize, setBatchPageSize] = useState(20);
  const [batchesLoading, setBatchesLoading] = useState(false);
  const [batchesError, setBatchesError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const overviewSeqRef = useRef(0);
  const batchesSeqRef = useRef(0);

  const loadOverview = useCallback(async () => {
    const seq = ++overviewSeqRef.current;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const res = await fetch('/api/operation-logs/retention-overview', {
        credentials: 'include',
      });
      const j = (await res.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: RetentionOverview;
      } | null;
      if (!res.ok || !j || j.code !== 0 || !j.data) {
        throw new Error(j?.message || `请求失败 (${res.status})`);
      }
      if (seq !== overviewSeqRef.current) return;
      setOverview(j.data);
    } catch (e) {
      if (seq !== overviewSeqRef.current) return;
      setOverviewError((e as Error).message || '加载留存概览失败');
    } finally {
      if (seq === overviewSeqRef.current) setOverviewLoading(false);
    }
  }, []);

  const loadBatches = useCallback(async (page: number, pageSize: number) => {
    const seq = ++batchesSeqRef.current;
    setBatchPage(page);
    setBatchPageSize(pageSize);
    setBatchesLoading(true);
    setBatchesError(null);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      const res = await fetch(`/api/operation-logs/archive-batches?${qs.toString()}`, {
        credentials: 'include',
      });
      const j = (await res.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: { list?: ArchiveBatchRow[]; total?: number };
      } | null;
      if (!res.ok || !j || j.code !== 0 || !j.data) {
        throw new Error(j?.message || `请求失败 (${res.status})`);
      }
      if (seq !== batchesSeqRef.current) return;
      setBatches({ list: j.data.list ?? [], total: j.data.total ?? 0 });
    } catch (e) {
      if (seq !== batchesSeqRef.current) return;
      setBatchesError((e as Error).message || '加载归档批次失败');
    } finally {
      if (seq === batchesSeqRef.current) setBatchesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    void loadBatches(1, 20);
  }, [loadBatches, loadOverview]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadOverview(), loadBatches(batchPage, batchPageSize)]);
  }, [batchPage, batchPageSize, loadBatches, loadOverview]);

  const handleConfigSaved = useCallback(() => {
    void loadOverview();
  }, [loadOverview]);

  const runNow = useCallback(async () => {
    if (running) return;
    setRunning(true);
    try {
      const res = await fetch('/api/operation-logs/archive-run', {
        method: 'POST',
        credentials: 'include',
      });
      const j = (await res.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: { jobRun?: ArchiveJobRun | null } | null;
      } | null;
      if (!res.ok || !j || j.code !== 0) {
        message.error(j?.message || '归档清理失败');
        return;
      }
      const jobRun = j.data?.jobRun;
      if (jobRun?.status === 'SUCCESS') {
        message.success(`归档清理完成，本次清理 ${jobRun.updated ?? 0} 条超期日志`);
      } else if (jobRun?.status === 'PARTIAL') {
        message.warning(jobRun.errorMessage || '归档部分完成');
      } else if (jobRun) {
        message.error(jobRun.errorMessage || '归档清理失败，请到系统概览任务记录查看详情');
      } else {
        message.info('本次未执行（可能有同名任务正在运行）');
      }
    } catch (e) {
      message.error((e as Error).message || '归档清理失败');
    } finally {
      setRunning(false);
      await loadAll();
    }
  }, [loadAll, message, running]);

  const downloadArchive = useCallback(
    async (r: ArchiveBatchRow) => {
      if (downloadingId) return;
      setDownloadingId(r.id);
      try {
        await downloadExcel(
          `/api/operation-logs/archive-batches/${r.id}/download`,
          `operation-log-archive-${r.id}.jsonl.gz`,
        );
      } catch (e) {
        message.error((e as Error).message || '下载归档包失败');
      } finally {
        setDownloadingId(null);
      }
    },
    [downloadingId, message],
  );

  const batchColumns = useMemo<TableColumnsType<ArchiveBatchRow>>(() => {
    const cols: TableColumnsType<ArchiveBatchRow> = [
      {
        title: '归档数据起止',
        key: 'range',
        width: 290,
        render: (_, r) => `${formatDateTime(r.fromAt)} ~ ${formatDateTime(r.toAt)}`,
      },
      { title: '记录条数', dataIndex: 'recordCount', width: 100 },
      {
        title: '文件大小',
        dataIndex: 'fileSize',
        width: 110,
        render: (v: number) => formatBytes(v),
      },
      {
        title: 'SHA-256',
        dataIndex: 'sha256',
        width: 150,
        render: (v: string | null) =>
          v ? (
            <Tooltip title={v}>
              <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
                {v.slice(0, 12)}…
              </span>
            </Tooltip>
          ) : (
            '—'
          ),
      },
      {
        title: '执行时间',
        dataIndex: 'createdAt',
        width: 160,
        render: (v: string) => formatDateTime(v),
      },
      {
        title: '执行人',
        dataIndex: 'triggeredByName',
        width: 110,
        render: (v: string | null) => v ?? '系统 cron',
      },
    ];
    if (canExport) {
      cols.push({
        title: '操作',
        key: 'action',
        width: 120,
        render: (_, r) => (
          <Button
            type="link"
            size="small"
            icon={<DownloadOutlined />}
            loading={downloadingId === r.id}
            onClick={() => void downloadArchive(r)}
          >
            下载归档包
          </Button>
        ),
      });
    }
    return cols;
  }, [canExport, downloadArchive, downloadingId]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0, maxWidth: '100%' }}>
      {overviewError ? (
        <Alert
          type="error"
          showIcon
          title="留存概览加载失败"
          description={overviewError}
          action={
            <Button size="small" onClick={() => void loadOverview()}>
              重试
            </Button>
          }
        />
      ) : null}

      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="日志总条数"
              value={overview?.totalLogs ?? '—'}
              loading={overviewLoading && !overview}
            />
          </div>
        </Col>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="最早日志时间"
              value={overview ? (overview.earliestAt ? formatDate(overview.earliestAt) : '—') : '—'}
              loading={overviewLoading && !overview}
            />
          </div>
        </Col>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="当前保留年限"
              value={overview ? `${overview.retentionYears} 年` : '—'}
              loading={overviewLoading && !overview}
            />
          </div>
        </Col>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="预计可归档条数"
              value={overview?.purgeableCount ?? '—'}
              loading={overviewLoading && !overview}
            />
          </div>
        </Col>
      </Row>

      <section style={SECTION_STYLE}>
        <Typography.Title level={5} style={{ marginTop: 0 }}>
          保留年限设置
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          保留 3～10 年，默认 5 年；保存后即时生效，下次归档按新年限执行。
        </Typography.Paragraph>
        <ConfigScopePanel
          scope="operationLog"
          readOnly={!canRun}
          onSaved={handleConfigSaved}
        />
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
        {overview ? (
          <Alert
            type="info"
            showIcon
            title={`截止时间 ${formatDate(overview.cutoff)} 之前的日志将先压缩上传 MinIO 归档备份，校验成功后才删除数据库记录`}
          />
        ) : null}
        <Space size={12} wrap align="center">
          <Popconfirm
            title={`确认立即归档清理预计 ${overview?.purgeableCount ?? 0} 条超期日志？`}
            okText="确认"
            cancelText="取消"
            onConfirm={() => void runNow()}
          >
            <Button
              type="primary"
              danger
              loading={running}
              disabled={!canRun || !overview || overview.purgeableCount === 0}
            >
              立即执行一次归档清理
            </Button>
          </Popconfirm>
          {overview && overview.purgeableCount === 0 ? (
            <Typography.Text type="secondary">当前无超期可归档日志</Typography.Text>
          ) : null}
          {!canRun ? (
            <Typography.Text type="secondary">
              需操作日志修改权限才能手动执行归档与修改保留年限
            </Typography.Text>
          ) : null}
        </Space>
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 12 }}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            归档批次
          </Typography.Title>
          {overview ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              累计 {overview.archiveBatchCount} 个批次 / {overview.archivedRecordsTotal} 条归档记录
            </Typography.Text>
          ) : null}
        </div>
        {batchesError ? (
          <Alert
            type="error"
            showIcon
            title="归档批次加载失败"
            description={batchesError}
            action={
              <Button
                size="small"
                onClick={() => void loadBatches(batchPage, batchPageSize)}
              >
                重试
              </Button>
            }
          />
        ) : null}
        <Table<ArchiveBatchRow>
          rowKey="id"
          loading={batchesLoading}
          dataSource={batches.list}
          columns={batchColumns}
          scroll={{ x: 1000 }}
          pagination={{
            current: batchPage,
            pageSize: batchPageSize,
            total: batches.total,
            showSizeChanger: true,
            showTotal: (t) => `共 ${t} 个批次`,
            onChange: (p, ps) => {
              void loadBatches(p, ps);
            },
          }}
        />
      </section>
    </div>
  );
}
