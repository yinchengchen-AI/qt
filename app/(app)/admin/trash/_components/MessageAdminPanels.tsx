'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type Key } from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { ProTable, type ActionType, type ProColumns } from '@ant-design/pro-components';
import {
  Alert,
  App as AntdApp,
  Button,
  DatePicker,
  Empty,
  Input,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  DeleteOutlined,
  InboxOutlined,
  ReloadOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { ErrorBox } from '@/components/ui/callout';
import { DateTimeCell } from '@/components/ui/table-cells';
import { StatusTag } from '@/components/ui/status-tag';
import { useResponsive } from '@/lib/client/use-breakpoint';
import { buildMessageLinkHref } from '@/lib/message/link';
import { useT } from '@/lib/shared/i18n';
import { getStatusOptions } from '@/lib/shared/status';
import {
  buildMessageListUrl,
  getMaintenanceNotice,
  getMessagePanelCapabilities,
  getRecycleExpiry,
  isRetentionRules,
  normalizeUsersPayload,
  type MaintenanceTask,
  type PermissionLike,
  type RetentionRules,
  type UserMini as UserMiniShape,
} from './message-admin-helpers';

type Mode = 'archive' | 'recycle';

type ArchiveRow = {
  id: string;
  receiverUserId: string;
  type: string;
  title: string;
  content: string;
  link: { kind: string; id: string } | null;
  readAt: string | null;
  createdAt: string;
  archivedAt: string;
};

type RecycleRow = {
  id: string;
  receiverUserId: string;
  type: string;
  title: string;
  content: string;
  link: { kind: string; id: string } | null;
  readAt: string | null;
  createdAt: string;
  deletedAt: string;
};

type UserMini = UserMiniShape;
type MessageRow = ArchiveRow | RecycleRow;

type ApiEnvelope = {
  code?: number;
  message?: string;
  data?: unknown;
};

const { Text } = Typography;
const MESSAGE_TYPE_OPTIONS = getStatusOptions('message');
const EMPTY_PERMISSIONS: readonly PermissionLike[] = [];
const PURGE_SINGLE_WARNING = '立即永久删除，不受保留天数限制且不可恢复';
const PURGE_BATCH_WARNING = '立即永久删除所选消息（不受保留天数限制，不可恢复）';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readApiEnvelope(res: Response): Promise<ApiEnvelope> {
  const parsed: unknown = await res.json().catch(() => null);
  if (isRecord(parsed)) return parsed as ApiEnvelope;
  return { code: -1, message: `请求失败 (${res.status})` };
}

function MessagePanel({ mode }: { mode: Mode }) {
  const t = useT();
  const { isMobile } = useResponsive();
  const { data: session } = useSession();
  const { message } = AntdApp.useApp();
  const actionRef = useRef<ActionType>(undefined);

  const [month, setMonth] = useState<string>('');
  const [keywordInput, setKeywordInput] = useState('');
  const [q, setQ] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [receiverUserId, setReceiverUserId] = useState<string | undefined>(undefined);
  const [users, setUsers] = useState<UserMini[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<RetentionRules | null>(null);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [runningTask, setRunningTask] = useState<MaintenanceTask | null>(null);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const runningTaskRef = useRef<MaintenanceTask | null>(null);

  const perms = session?.user.permissions ?? EMPTY_PERMISSIONS;
  const {
    canRead,
    canUpdate,
    canDelete,
    canAdjustRetention,
    showRowSelection,
    showActionColumn,
  } = getMessagePanelCapabilities(perms, mode);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    const loadUsers = async () => {
      setUsersLoading(true);
      try {
        const res = await fetch('/api/admin/messages-archive/users', {
          credentials: 'include',
        });
        const j = await readApiEnvelope(res);
        if (!cancelled && mountedRef.current && res.ok && j.code === 0) {
          setUsers(normalizeUsersPayload(j.data));
        }
      } catch {
        if (!cancelled && mountedRef.current) setUsers([]);
      } finally {
        if (!cancelled && mountedRef.current) setUsersLoading(false);
      }
    };
    void loadUsers();
    return () => {
      cancelled = true;
    };
  }, [canRead]);

  const loadRules = useCallback(async () => {
    setRulesLoading(true);
    try {
      const res = await fetch('/api/admin/trash/retention-rules', {
        credentials: 'include',
      });
      const j = await readApiEnvelope(res);
      if (mountedRef.current && res.ok && j.code === 0 && isRetentionRules(j.data)) {
        setRules(j.data);
      }
    } catch {
      // 留存统计暂时不可用时保留上次结果，不阻断列表操作。
    } finally {
      if (mountedRef.current) setRulesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canRead) void loadRules();
  }, [canRead, loadRules]);

  const refreshTableAndRules = useCallback(async () => {
    try {
      await actionRef.current?.reload?.();
    } catch {
      message.error('刷新列表失败，请稍后手动刷新');
    }
    await loadRules();
  }, [loadRules, message]);

  const moveArchiveToInbox = useCallback(
    async (id: string) => {
      if (!canUpdate || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      try {
        const res = await fetch(
          `/api/admin/messages-archive/${encodeURIComponent(id)}/restore`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'archive' }),
          },
        );
        const j = await readApiEnvelope(res);
        if (res.ok && j.code === 0) {
          message.success('已移回收件箱（1 条）');
          await refreshTableAndRules();
        } else {
          message.error(j.message || '操作失败，请稍后重试');
        }
      } catch {
        message.error('操作失败，请检查网络后重试');
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [canUpdate, message, refreshTableAndRules],
  );

  const runBatch = useCallback(
    async (keys: Key[], action: 'restore' | 'purge') => {
      if (keys.length === 0 || busyRef.current) return;
      const allowed =
        action === 'purge' ? canDelete && mode === 'recycle' : canUpdate;
      if (!allowed) return;
      if (keys.length > 200) {
        message.warning('单次最多操作 200 条消息，请分批执行');
        return;
      }

      const ids = keys.map(String);
      busyRef.current = true;
      setBusy(true);
      try {
        const res = await fetch('/api/admin/messages-archive/batch', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, mode, action }),
        });
        const j = await readApiEnvelope(res);
        if (res.ok && j.code === 0) {
          const affected =
            isRecord(j.data) &&
            typeof j.data.affected === 'number' &&
            Number.isFinite(j.data.affected)
              ? j.data.affected
              : ids.length;
          message.success(
            action === 'purge'
              ? `已永久删除 ${affected} 条消息`
              : mode === 'archive'
                ? `已移回 ${affected} 条消息到收件箱`
                : `已恢复 ${affected} 条消息`,
          );
          if (mountedRef.current) setSelectedRowKeys([]);
          await refreshTableAndRules();
        } else {
          message.error(j.message || '操作失败，请稍后重试');
        }
      } catch {
        message.error('操作失败，请检查网络后重试');
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [canDelete, canUpdate, message, mode, refreshTableAndRules],
  );

  const runMaintenance = useCallback(
    async (task: MaintenanceTask) => {
      if (!canUpdate || runningTaskRef.current !== null) return;
      runningTaskRef.current = task;
      setRunningTask(task);
      try {
        const res = await fetch('/api/admin/trash/run-maintenance', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task }),
        });
        const j = await readApiEnvelope(res);
        const notice = getMaintenanceNotice(task, j);
        if (notice.type === 'success') message.success(notice.text);
        else if (notice.type === 'info') message.info(notice.text);
        else if (notice.type === 'warning') message.warning(notice.text);
        else message.error(notice.text);
      } catch {
        message.error('网络异常，任务执行失败');
      } finally {
        runningTaskRef.current = null;
        if (mountedRef.current) {
          setRunningTask(null);
          setSelectedRowKeys([]);
        }
        await refreshTableAndRules();
      }
    },
    [canUpdate, message, refreshTableAndRules],
  );

  const typesKey = types.join(',');
  const queryParams = useMemo(
    () => ({
      mode,
      receiverUserId,
      month,
      typesKey,
      q,
    }),
    [mode, receiverUserId, month, typesKey, q],
  );

  const requestMessages = useCallback(
    async (
      params: Record<string, unknown> & { current?: number; pageSize?: number },
    ) => {
      try {
        const url = buildMessageListUrl({
          mode,
          page: params.current,
          pageSize: params.pageSize,
          receiverUserId: params.receiverUserId,
          month: params.month,
          types: params.typesKey,
          q: params.q,
        });
        const res = await fetch(url, { credentials: 'include' });
        const j = await readApiEnvelope(res);
        if (!res.ok || j.code !== 0) {
          message.error(j.message || '加载消息失败');
          return { data: [], total: 0, success: false };
        }
        const list =
          isRecord(j.data) && Array.isArray(j.data.list)
            ? (j.data.list as MessageRow[])
            : [];
        const total =
          isRecord(j.data) &&
          typeof j.data.total === 'number' &&
          Number.isFinite(j.data.total)
            ? j.data.total
            : 0;
        return { data: list, total, success: true };
      } catch {
        message.error('网络异常，加载消息失败');
        return { data: [], total: 0, success: false };
      }
    },
    [message, mode],
  );

  const usersById = useMemo(
    () => new Map(users.map((user) => [user.id, user])),
    [users],
  );
  const purgeRetentionDays = rules?.purgeDeletedAfterDays ?? 30;

  const columns = useMemo<ProColumns<MessageRow>[]>(() => {
    const base: ProColumns<MessageRow>[] = [
      {
        title: t('admin.messagesArchive.column.type'),
        dataIndex: 'type',
        width: 130,
        render: (_, row) => <StatusTag status={row.type} domain="message" />,
      },
      {
        title: t('admin.messagesArchive.column.receiverName'),
        dataIndex: 'receiverUserId',
        width: 160,
        render: (_, row) => {
          const user = usersById.get(row.receiverUserId);
          if (user) {
            return (
              <Text style={{ fontSize: 12 }}>
                {user.name} ({user.employeeNo})
              </Text>
            );
          }
          return (
            <Text code style={{ fontSize: 11 }}>
              {row.receiverUserId}
            </Text>
          );
        },
      },
      {
        title: '标题与内容',
        dataIndex: 'title',
        width: 300,
        render: (_, row) => (
          <div style={{ minWidth: 0 }}>
            <Text strong style={{ display: 'block', marginBottom: 2 }}>
              {row.title}
            </Text>
            <Typography.Paragraph
              type="secondary"
              ellipsis={{ rows: 1 }}
              style={{ fontSize: 12, marginBottom: 0 }}
            >
              {row.content}
            </Typography.Paragraph>
          </div>
        ),
      },
      {
        title: t('admin.messagesArchive.column.link'),
        dataIndex: 'link',
        width: 120,
        render: (_, row) => {
          const href = buildMessageLinkHref(row.link);
          return href ? (
            <Link href={href}>查看关联业务</Link>
          ) : (
            <Text type="secondary">—</Text>
          );
        },
      },
      {
        title: t('admin.messagesArchive.column.createdAt'),
        dataIndex: 'createdAt',
        width: 170,
        render: (_, row) => <DateTimeCell value={row.createdAt} />,
      },
    ];

    if (mode === 'archive') {
      base.push({
        title: t('admin.messagesArchive.column.archivedAt'),
        dataIndex: 'archivedAt',
        width: 170,
        render: (_, row) => (
          <DateTimeCell value={(row as ArchiveRow).archivedAt} />
        ),
      });
    } else {
      base.push(
        {
          title: '软删时间',
          dataIndex: 'deletedAt',
          width: 170,
          render: (_, row) => <DateTimeCell value={(row as RecycleRow).deletedAt} />,
        },
        {
          title: '预计清除时间',
          key: 'expectedPurgeAt',
          width: 170,
          render: (_, row) => {
            const expiry = getRecycleExpiry(
              (row as RecycleRow).deletedAt,
              purgeRetentionDays,
            );
            return (
              <Space size={6} wrap>
                <span>{expiry.dateText}</span>
                {expiry.expiringSoon ? (
                  <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                    即将清除
                  </Tag>
                ) : null}
              </Space>
            );
          },
        },
      );
    }

    if (showActionColumn) {
      base.push({
        title: t('messages.column.actions'),
        key: 'actions',
        width: mode === 'archive' ? 130 : 190,
        render: (_, row) => (
          <Space size={4} wrap>
            {mode === 'archive' && canUpdate ? (
              <Popconfirm
                title="确认将该消息移回收件箱？"
                description="移回后接收人会重新收到一条未读消息。"
                okText="移回收件箱"
                cancelText="取消"
                onConfirm={() => moveArchiveToInbox(row.id)}
              >
                <Button
                  type="link"
                  size="small"
                  icon={<InboxOutlined />}
                  disabled={busy}
                >
                  移回收件箱
                </Button>
              </Popconfirm>
            ) : null}
            {mode === 'recycle' && canUpdate ? (
              <Popconfirm
                title="确认恢复该消息？"
                description="恢复后消息将回到接收人的收件箱。"
                okText="恢复"
                cancelText="取消"
                onConfirm={() => runBatch([row.id], 'restore')}
              >
                <Button
                  type="link"
                  size="small"
                  icon={<UndoOutlined />}
                  disabled={busy}
                >
                  恢复
                </Button>
              </Popconfirm>
            ) : null}
            {mode === 'recycle' && canDelete ? (
              <Popconfirm
                title={PURGE_SINGLE_WARNING}
                description="确认彻底删除该消息？删除后立即生效，不可撤销。"
                okText="彻底删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => runBatch([row.id], 'purge')}
              >
                <Button
                  type="link"
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  disabled={busy}
                >
                  彻底删除
                </Button>
              </Popconfirm>
            ) : null}
          </Space>
        ),
      });
    }

    return base;
  }, [
    busy,
    canDelete,
    canUpdate,
    mode,
    moveArchiveToInbox,
    purgeRetentionDays,
    runBatch,
    showActionColumn,
    t,
    usersById,
  ]);

  if (!canRead) {
    return (
      <div style={{ minWidth: 0, maxWidth: '100%' }}>
        <ErrorBox title="无权限访问">
          当前账号没有查看消息归档与消息回收的权限，请联系管理员授权。
        </ErrorBox>
      </div>
    );
  }

  const ruleText = rules
    ? mode === 'archive'
      ? `已读满 ${rules.archiveAfterReadDays} 天自动归档 · 当前符合归档条件待处理 ${rules.archivePendingEstimate} 条`
      : `软删满 ${rules.purgeDeletedAfterDays} 天自动清除 · 未来 7 天将清除 ${rules.purgeNext7DaysCount} 条 · 已超期待清理 ${rules.overduePurgeCount} 条`
    : '';

  return (
    <div style={{ minWidth: 0, maxWidth: '100%', width: '100%' }}>
      {rules ? (
        <Alert
          type="info"
          showIcon
          title={ruleText}
          style={{ marginBottom: 12 }}
        />
      ) : null}

      {canUpdate || canAdjustRetention ? (
        <Space wrap size={8} style={{ marginBottom: 12, maxWidth: '100%' }}>
          {canUpdate && mode === 'archive' ? (
            <Button
              type="primary"
              loading={runningTask === 'message-archive'}
              disabled={runningTask !== null}
              onClick={() => {
                void runMaintenance('message-archive');
              }}
            >
              立即执行归档
            </Button>
          ) : null}
          {canUpdate && mode === 'recycle' ? (
            <Popconfirm
              title="确认按保留规则清理已超期消息？"
              description="仅清理已超过保留天数的软删消息，未超期消息不受影响。"
              okText="立即清理"
              cancelText="取消"
              onConfirm={() =>
                runMaintenance('message-recycle-purge')
              }
            >
              <Button
                danger
                loading={runningTask === 'message-recycle-purge'}
                disabled={runningTask !== null}
              >
                立即清理超期消息
              </Button>
            </Popconfirm>
          ) : null}
          {canAdjustRetention ? (
            <Link href="/admin/dictionaries?tab=params">调整保留天数</Link>
          ) : null}
        </Space>
      ) : null}

      <Space wrap size={8} style={{ marginBottom: 12, maxWidth: '100%' }}>
        <Select
          aria-label="接收人筛选"
          allowClear
          showSearch
          optionFilterProp="label"
          loading={usersLoading}
          placeholder={t('admin.messagesArchive.filter.receiver')}
          style={{ width: 190, maxWidth: '100%' }}
          value={receiverUserId}
          onChange={(value) => {
            setReceiverUserId(value ?? undefined);
            setSelectedRowKeys([]);
          }}
          options={users.map((user) => ({
            value: user.id,
            label: `${user.name} (${user.employeeNo})`,
          }))}
        />
        {mode === 'archive' ? (
          <DatePicker.MonthPicker
            aria-label="归档月份筛选"
            allowClear
            placeholder={t('admin.messagesArchive.filter.month')}
            style={{ width: 150, maxWidth: '100%' }}
            value={month ? dayjs(month, 'YYYY-MM') : null}
            onChange={(date: Dayjs | null) => {
              setMonth(date ? date.format('YYYY-MM') : '');
              setSelectedRowKeys([]);
            }}
          />
        ) : null}
        <Select
          aria-label="消息类型筛选"
          mode="multiple"
          allowClear
          placeholder={t('admin.messagesArchive.filter.typesPlaceholder')}
          style={{ minWidth: isMobile ? 180 : 220, maxWidth: '100%' }}
          value={types}
          maxTagCount={isMobile ? 1 : 3}
          onChange={(value) => {
            setTypes(value);
            setSelectedRowKeys([]);
          }}
          options={MESSAGE_TYPE_OPTIONS}
        />
        <Input.Search
          allowClear
          maxLength={100}
          placeholder={t('admin.messagesArchive.filter.searchPlaceholder')}
          value={keywordInput}
          style={{ width: isMobile ? 250 : 240, maxWidth: '100%' }}
          onChange={(event) => {
            const value = event.target.value;
            setKeywordInput(value);
            if (!value) {
              setQ('');
              setSelectedRowKeys([]);
            }
          }}
          onSearch={(value) => {
            setQ(value.trim());
            setSelectedRowKeys([]);
          }}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={rulesLoading}
          onClick={() => {
            void refreshTableAndRules();
          }}
        >
          刷新
        </Button>
      </Space>

      {selectedRowKeys.length > 0 && showRowSelection ? (
        <Space wrap size={8} style={{ marginBottom: 12 }}>
          <Text strong>已选 {selectedRowKeys.length} 条</Text>
          {canUpdate ? (
            <Button
              type="primary"
              size="small"
              icon={<UndoOutlined />}
              loading={busy}
              disabled={busy}
              onClick={() => {
                void runBatch(selectedRowKeys, 'restore');
              }}
            >
              {mode === 'archive'
                ? `批量移回 (${selectedRowKeys.length})`
                : `批量恢复 (${selectedRowKeys.length})`}
            </Button>
          ) : null}
          {mode === 'recycle' && canDelete ? (
            <Popconfirm
              title={PURGE_BATCH_WARNING}
              description={`本次将立即永久删除所选 ${selectedRowKeys.length} 条消息，不受保留天数限制，不可恢复。`}
              okText="确认永久删除"
              okButtonProps={{ danger: true }}
              cancelText="取消"
              onConfirm={() => runBatch(selectedRowKeys, 'purge')}
            >
              <Button
                danger
                size="small"
                icon={<DeleteOutlined />}
                loading={busy}
                disabled={busy}
              >
                {`批量彻底删除 (${selectedRowKeys.length})`}
              </Button>
            </Popconfirm>
          ) : null}
          <Button
            size="small"
            disabled={busy}
            onClick={() => setSelectedRowKeys([])}
          >
            清空选择
          </Button>
        </Space>
      ) : null}

      <div style={{ minWidth: 0, maxWidth: '100%' }}>
        <ProTable<MessageRow>
          key={mode}
          actionRef={actionRef}
          rowKey="id"
          search={false}
          cardBordered={false}
          params={queryParams}
          request={requestMessages}
          columns={columns}
          rowSelection={
            showRowSelection
              ? {
                  selectedRowKeys,
                  onChange: (keys) => setSelectedRowKeys(keys),
                }
              : undefined
          }
          pagination={{
            pageSize: 20,
            defaultPageSize: 20,
            showSizeChanger: true,
            size: isMobile ? 'small' : undefined,
          }}
          options={{
            reload: () => actionRef.current?.reload?.(),
            density: !isMobile,
          }}
          scroll={{ x: 'max-content' }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  mode === 'archive'
                    ? t('admin.messagesArchive.empty.archive')
                    : t('admin.messagesArchive.empty.recycle')
                }
              />
            ),
          }}
        />
      </div>
    </div>
  );
}

export function MessageArchivePanel() {
  return <MessagePanel mode="archive" />;
}

export function MessageRecyclePanel() {
  return <MessagePanel mode="recycle" />;
}
