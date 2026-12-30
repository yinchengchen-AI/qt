"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Key } from 'react';
import { useSession } from 'next-auth/react';
import type { Dayjs } from 'dayjs';
import {
  Alert,
  App as AntdApp,
  Button,
  Checkbox,
  DatePicker,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ReloadOutlined, UndoOutlined } from '@ant-design/icons';
import { formatDateTime } from '@/lib/shared/format';
import {
  TRASH_ENTITY_TYPES,
  buildRestoreRequestItems,
  buildTrashListUrl,
  canSubmitRestoreBatch,
  createRestoreFormState,
  restoreItemKey,
  type RestoreParentChecks,
  type RestoreOverridesMap,
  type TrashEntityFilter,
  type TrashEntityType,
  type TrashListCounts,
  type TrashListResultView,
  type TrashPreflightView,
  type TrashItemView,
} from '@/lib/shared/trash-restore-form';

const ENTITY_META: Record<TrashEntityType, { label: string; color: string }> = {
  Customer: { label: '客户', color: 'blue' },
  Contract: { label: '合同', color: 'green' },
  Attachment: { label: '附件', color: 'purple' },
  Announcement: { label: '公告', color: 'cyan' },
};

const ENTITY_FILTER_OPTIONS: Array<{ value: TrashEntityFilter; label: string }> = [
  { value: '', label: '全部类型' },
  ...TRASH_ENTITY_TYPES.map((entityType) => ({
    value: entityType,
    label: ENTITY_META[entityType].label,
  })),
];

type DateRangeValue = [Dayjs | null, Dayjs | null] | null;

type ApiEnvelope = {
  code?: number;
  message?: string;
  data?: unknown;
};

type RestoreResultItemView = {
  entityType: string;
  id: string;
  name: string;
};

type RestoreFailureItemView = RestoreResultItemView & {
  reason: string;
};

type RestoreResultView = {
  succeeded: RestoreResultItemView[];
  failed: RestoreFailureItemView[];
  succeededCount: number;
  failedCount: number;
};

type TrashListViewQuery = {
  entityType: TrashEntityFilter;
  keyword: string;
  from: string | null;
  to: string | null;
  page: number;
  pageSize: number;
};

function queryKeyOf(view: TrashListViewQuery): string {
  return JSON.stringify([
    view.entityType,
    view.keyword,
    view.from,
    view.to,
    view.page,
    view.pageSize,
  ]);
}

function emptyCounts(): TrashListCounts {
  return { Customer: 0, Contract: 0, Attachment: 0, Announcement: 0 };
}

function normalizeCounts(raw: Partial<Record<TrashEntityType, number>> | undefined): TrashListCounts {
  const counts = emptyCounts();
  for (const entityType of TRASH_ENTITY_TYPES) {
    const value = raw?.[entityType];
    counts[entityType] = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  }
  return counts;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

async function requestData<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'include', ...init });
  const json = (await res.json().catch(() => null)) as ApiEnvelope | null;
  if (!res.ok || !json || json.code !== 0) {
    throw new Error(json?.message || `请求失败 (${res.status})`);
  }
  return json.data as T;
}

function entityMeta(entityType: string): { label: string; color: string } {
  return ENTITY_META[entityType as TrashEntityType] ?? { label: entityType, color: 'default' };
}

function RestorePreflightItemView({
  item,
  overrides,
  parentChecked,
  onOverrideChange,
  onParentCheckChange,
}: {
  item: TrashPreflightView;
  overrides: Record<string, string>;
  parentChecked: boolean;
  onOverrideChange: (field: string, value: string) => void;
  onParentCheckChange: (checked: boolean) => void;
}) {
  const meta = entityMeta(item.entityType);
  return (
    <div style={{ padding: '12px 0', borderBottom: '1px solid #f0f0f0' }}>
      <Space size={8} wrap style={{ marginBottom: 6 }}>
        <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
          {meta.label}
        </Tag>
        <Typography.Text strong>{item.label}</Typography.Text>
      </Space>

      {!item.canRestore ? (
        <div>
          <Typography.Text type="secondary">{item.error ?? '不可恢复'}</Typography.Text>
        </div>
      ) : (
        <div>
          {item.conflicts.map((conflict) => {
            const value = overrides[conflict.field] ?? '';
            return (
              <div key={conflict.field} style={{ marginTop: 8 }}>
                <div style={{ marginBottom: 4 }}>
                  <Typography.Text type="danger">
                    {conflict.label} 已被占用（当前：{conflict.currentValue}）
                  </Typography.Text>
                </div>
                <Input
                  aria-label={`${item.label}-${conflict.label}`}
                  value={value}
                  maxLength={conflict.field === 'contractNo' ? 50 : 32}
                  placeholder={
                    conflict.field === 'contractNo'
                      ? '请输入新的合同编号'
                      : '可填新信用代码，或留空表示清除信用代码'
                  }
                  onChange={(e) => onOverrideChange(conflict.field, e.target.value)}
                />
                {conflict.field === 'contractNo' && !value.trim() ? (
                  <div style={{ marginTop: 4 }}>
                    <Typography.Text type="danger" style={{ fontSize: 12 }}>
                      请输入非空的新合同编号
                    </Typography.Text>
                  </div>
                ) : null}
              </div>
            );
          })}

          {item.requiresParentRestore ? (
            <div style={{ marginTop: 10 }}>
              <Checkbox checked={parentChecked} onChange={(e) => onParentCheckChange(e.target.checked)}>
                {item.parent ? `同时恢复所属客户（${item.parent.label}）` : '同时恢复所属客户'}
              </Checkbox>
              <div style={{ marginTop: 4, fontSize: 12, color: '#888' }}>
                将连同所属客户一并恢复；未勾选时无法提交恢复。
              </div>
            </div>
          ) : null}
        </div>
      )}

      {item.parent && !item.requiresParentRestore ? (
        <div style={{ marginTop: 6, fontSize: 12, color: '#888' }}>
          {item.parent.isDeleted
            ? `关联记录仍在回收站，可稍后单独恢复：${item.parent.label}`
            : `父级关联：${item.parent.label}（未删除）`}
        </div>
      ) : null}
    </div>
  );
}

function RestoreResultContent({ result }: { result: RestoreResultView }) {
  const alertType =
    result.failedCount === 0 ? 'success' : result.succeededCount > 0 ? 'warning' : 'error';
  return (
    <div>
      <Alert
        type={alertType}
        showIcon
        title={`成功 ${result.succeededCount} 条 / 失败 ${result.failedCount} 条`}
      />
      {result.failed.length > 0 ? (
        <ul style={{ margin: '12px 0 0', paddingInlineStart: 20 }}>
          {result.failed.map((item) => (
            <li key={`${item.entityType}:${item.id}`}>
              <Typography.Text strong>{item.name}</Typography.Text>
              <span>：{item.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function BusinessTrashTab() {
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const perms = session?.user.permissions ?? [];
  const canRestore = perms.some(
    (permission) =>
      permission.resource === 'SYSTEM_DATA' &&
      (permission.actions as string[]).includes('UPDATE'),
  );

  const [rows, setRows] = useState<TrashItemView[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<TrashListCounts>(emptyCounts);
  const [loading, setLoading] = useState(false);

  const [entityType, setEntityType] = useState<TrashEntityFilter>('');
  const [keywordInput, setKeywordInput] = useState('');
  const [appliedKeyword, setAppliedKeyword] = useState('');
  const [dateRange, setDateRange] = useState<DateRangeValue>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);

  const [preflightBusy, setPreflightBusy] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [preflightList, setPreflightList] = useState<TrashPreflightView[]>([]);
  const [overridesMap, setOverridesMap] = useState<RestoreOverridesMap>({});
  const [parentChecks, setParentChecks] = useState<RestoreParentChecks>({});
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreResultView | null>(null);

  const loadSeqRef = useRef(0);
  const preflightSeqRef = useRef(0);
  const preflightBusyRef = useRef(false);
  const restoreBusyRef = useRef(false);

  const viewQuery: TrashListViewQuery = useMemo(() => {
    const start = dateRange?.[0];
    const end = dateRange?.[1];
    return {
      entityType,
      keyword: appliedKeyword,
      from: start?.isValid() ? start.startOf('day').toDate().toISOString() : null,
      to: end?.isValid() ? end.endOf('day').toDate().toISOString() : null,
      page,
      pageSize,
    };
  }, [entityType, appliedKeyword, dateRange, page, pageSize]);

  const viewRef = useRef<TrashListViewQuery>(viewQuery);
  viewRef.current = viewQuery;

  const load = useCallback(async () => {
    const view = viewRef.current;
    const viewKey = queryKeyOf(view);
    const seq = ++loadSeqRef.current;
    const isCurrent = () =>
      seq === loadSeqRef.current && queryKeyOf(viewRef.current) === viewKey;

    setLoading(true);
    try {
      const data = await requestData<TrashListResultView>(buildTrashListUrl(view));
      if (!isCurrent()) return;
      const nextTotal =
        typeof data?.total === 'number' && Number.isFinite(data.total) ? data.total : 0;
      const maxPage = Math.max(1, Math.ceil(nextTotal / view.pageSize));
      if (view.page > maxPage) {
        setPage(1);
        return;
      }
      setRows(Array.isArray(data?.list) ? data.list : []);
      setTotal(nextTotal);
      setCounts(normalizeCounts(data?.counts));
    } catch (error) {
      if (!isCurrent()) return;
      setRows([]);
      setTotal(0);
      message.error(errorMessage(error, '加载业务回收站失败'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    viewRef.current = viewQuery;
    void load();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [viewQuery, load]);

  useEffect(() => {
    return () => {
      preflightSeqRef.current += 1;
    };
  }, []);

  const openRestore = useCallback(
    async (targetRows: TrashItemView[]) => {
      if (!canRestore || preflightBusyRef.current || targetRows.length === 0) return;
      const seen = new Set<string>();
      const uniqueRows: TrashItemView[] = [];
      for (const row of targetRows) {
        const key = restoreItemKey(row.entityType, row.id);
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueRows.push(row);
        if (uniqueRows.length >= 100) break;
      }
      if (uniqueRows.length === 0) return;

      const seq = ++preflightSeqRef.current;
      preflightBusyRef.current = true;
      setPreflightBusy(true);
      try {
        const data = await requestData<{ results: TrashPreflightView[] }>(
          '/api/admin/trash/preflight',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              items: uniqueRows.map((row) => ({ entityType: row.entityType, id: row.id })),
            }),
          },
        );
        if (seq !== preflightSeqRef.current) return;
        const results = Array.isArray(data?.results) ? data.results : [];
        const formState = createRestoreFormState(results);
        setPreflightList(results);
        setOverridesMap(formState.overridesMap);
        setParentChecks(formState.parentChecks);
        setRestoreOpen(true);
      } catch (error) {
        if (seq !== preflightSeqRef.current) return;
        setRestoreOpen(false);
        message.error(errorMessage(error, '恢复预检失败'));
      } finally {
        if (seq === preflightSeqRef.current) {
          preflightBusyRef.current = false;
          setPreflightBusy(false);
        }
      }
    },
    [canRestore, message],
  );

  const submitRestore = useCallback(async () => {
    if (!canRestore || restoreBusyRef.current) return;
    if (!canSubmitRestoreBatch(preflightList, overridesMap, parentChecks)) return;
    const items = buildRestoreRequestItems(preflightList, overridesMap, parentChecks);
    if (items.length === 0) return;

    restoreBusyRef.current = true;
    setRestoreBusy(true);
    try {
      const data = await requestData<RestoreResultView>('/api/admin/trash/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      const succeeded = Array.isArray(data?.succeeded) ? data.succeeded : [];
      const failed = Array.isArray(data?.failed) ? data.failed : [];
      const normalizedResult: RestoreResultView = {
        succeeded,
        failed,
        succeededCount:
          typeof data?.succeededCount === 'number' ? data.succeededCount : succeeded.length,
        failedCount: typeof data?.failedCount === 'number' ? data.failedCount : failed.length,
      };
      setRestoreOpen(false);
      setRestoreResult(normalizedResult);
      if (normalizedResult.succeededCount > 0) {
        setSelectedRowKeys([]);
        await load();
      }
    } catch (error) {
      message.error(errorMessage(error, '恢复失败'));
    } finally {
      restoreBusyRef.current = false;
      setRestoreBusy(false);
    }
  }, [canRestore, load, message, overridesMap, parentChecks, preflightList]);

  const columns = useMemo<ColumnsType<TrashItemView>>(() => {
    const baseColumns: ColumnsType<TrashItemView> = [
      {
        title: '类型',
        dataIndex: 'entityType',
        width: 100,
        render: (_, record) => {
          const meta = entityMeta(record.entityType);
          return <Tag color={meta.color}>{meta.label}</Tag>;
        },
      },
      {
        title: '名称与编号',
        dataIndex: 'name',
        width: 260,
        render: (_, record) => (
          <div>
            <div style={{ fontWeight: 600 }}>{record.name}</div>
            <div style={{ fontSize: 12, color: '#888' }}>
              {record.codeLabel || '—'}
              {record.statusText && record.statusText !== '—'
                ? ` · ${record.statusText}`
                : ''}
            </div>
          </div>
        ),
      },
      {
        title: '删除人',
        key: 'deletedBy',
        width: 150,
        render: (_, record) =>
          record.deletedBy ? (
            <div>
              <div>{record.deletedBy.name}</div>
              <div style={{ fontSize: 12, color: '#888' }}>{record.deletedBy.employeeNo}</div>
            </div>
          ) : (
            '历史未记录'
          ),
      },
      {
        title: '删除原因',
        dataIndex: 'reason',
        width: 220,
        ellipsis: { showTitle: false },
        render: (_, record) => (
          <Tooltip title={record.reason ?? undefined}>
            <span>{record.reason ?? '—'}</span>
          </Tooltip>
        ),
      },
      {
        title: '删除时间',
        dataIndex: 'deletedAt',
        width: 170,
        render: (_, record) => formatDateTime(record.deletedAt),
      },
      {
        title: '关联提示',
        key: 'relationNote',
        width: 220,
        render: (_, record) => (
          <div>
            {record.parentDeleted ? <Tag color="orange">父级已删除</Tag> : null}
            {record.relationNote ? (
              <div style={{ fontSize: 12, color: '#888' }}>{record.relationNote}</div>
            ) : null}
          </div>
        ),
      },
    ];

    if (canRestore) {
      baseColumns.push({
        title: '操作',
        key: 'actions',
        width: 90,
        fixed: 'right',
        render: (_, record) => (
          <Button
            type="link"
            size="small"
            disabled={preflightBusy}
            onClick={() => {
              void openRestore([record]);
            }}
          >
            恢复
          </Button>
        ),
      });
    }
    return baseColumns;
  }, [canRestore, openRestore, preflightBusy]);

  const selectedSet = new Set(selectedRowKeys.map((key) => String(key)));
  const selectedRows = rows.filter((row) => selectedSet.has(String(row.id)));
  const allPreflightBlocked =
    preflightList.length > 0 && preflightList.every((item) => !item.canRestore);
  const restoreConfirmDisabled =
    !canRestore ||
    preflightBusy ||
    restoreBusy ||
    !canSubmitRestoreBatch(preflightList, overridesMap, parentChecks);

  return (
    <div>
      <Space wrap size={8} style={{ marginBottom: 12 }}>
        {TRASH_ENTITY_TYPES.map((type) => (
          <Tag key={type} color={ENTITY_META[type].color} style={{ marginInlineEnd: 0 }}>
            {ENTITY_META[type].label} {counts[type]}
          </Tag>
        ))}
      </Space>

      <Space wrap style={{ marginBottom: 16 }}>
        <Select<TrashEntityFilter>
          aria-label="回收类型筛选"
          value={entityType}
          options={ENTITY_FILTER_OPTIONS}
          style={{ width: 140 }}
          onChange={(value) => {
            setEntityType(value);
            setPage(1);
            setSelectedRowKeys([]);
          }}
        />
        <Input.Search
          allowClear
          placeholder="搜索名称或编号"
          value={keywordInput}
          style={{ width: 260 }}
          onChange={(e) => {
            const value = e.target.value;
            setKeywordInput(value);
            if (!value) {
              setAppliedKeyword('');
              setPage(1);
              setSelectedRowKeys([]);
            }
          }}
          onSearch={(value) => {
            setAppliedKeyword(value.trim());
            setPage(1);
            setSelectedRowKeys([]);
          }}
        />
        <DatePicker.RangePicker
          value={dateRange}
          placeholder={['删除开始日期', '删除结束日期']}
          onChange={(dates) => {
            setDateRange(dates);
            setPage(1);
            setSelectedRowKeys([]);
          }}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => {
            setSelectedRowKeys([]);
            void load();
          }}
        >
          刷新
        </Button>
        {canRestore ? (
          <Button
            type="primary"
            icon={<UndoOutlined />}
            loading={preflightBusy}
            disabled={selectedRows.length === 0 || preflightBusy}
            onClick={() => {
              void openRestore(selectedRows);
            }}
          >
            批量恢复 ({selectedRows.length})
          </Button>
        ) : null}
      </Space>

      <Table<TrashItemView>
        rowKey="id"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1000 }}
        rowSelection={
          canRestore
            ? {
                selectedRowKeys,
                onChange: (keys) => setSelectedRowKeys(keys),
              }
            : undefined
        }
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          pageSizeOptions: [20, 50, 100],
          onChange: (nextPage, nextPageSize) => {
            setPage(nextPage);
            setPageSize(nextPageSize);
            setSelectedRowKeys([]);
          },
        }}
      />

      <Modal
        open={restoreOpen && canRestore}
        title="恢复确认"
        okText="确认恢复"
        cancelText="取消"
        width={760}
        okButtonProps={{ loading: restoreBusy, disabled: restoreConfirmDisabled }}
        onOk={() => {
          void submitRestore();
        }}
        onCancel={() => {
          if (!restoreBusy) setRestoreOpen(false);
        }}
        closable={!restoreBusy}
        keyboard={!restoreBusy}
      >
        {allPreflightBlocked ? (
          <Alert
            type="error"
            showIcon
            title="所选记录均不可恢复"
            description="请查看每条记录的不可恢复原因。"
            style={{ marginBottom: 8 }}
          />
        ) : null}
        {preflightList.map((item) => {
          const key = restoreItemKey(item.entityType, item.id);
          return (
            <RestorePreflightItemView
              key={key}
              item={item}
              overrides={overridesMap[key] ?? {}}
              parentChecked={parentChecks[key] ?? false}
              onOverrideChange={(field, value) => {
                setOverridesMap((prev) => ({
                  ...prev,
                  [key]: { ...(prev[key] ?? {}), [field]: value },
                }));
              }}
              onParentCheckChange={(checked) => {
                setParentChecks((prev) => ({ ...prev, [key]: checked }));
              }}
            />
          );
        })}
      </Modal>

      <Modal
        title="恢复结果"
        footer={null}
        width={640}
        open={restoreResult !== null}
        onCancel={() => setRestoreResult(null)}
      >
        {restoreResult ? <RestoreResultContent result={restoreResult} /> : null}
      </Modal>
    </div>
  );
}
