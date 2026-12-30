'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import {
  App as AntdApp,
  Alert,
  Button,
  Col,
  DatePicker,
  Popconfirm,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
  type TableColumnsType,
} from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { formatDateTime } from '@/lib/shared/format';

export type SecurityLogFilter = {
  keyword?: string;
  ip?: string;
  entity?: string;
  status?: string;
};

type SecuritySummaryView = {
  stats: {
    loginSuccess: number;
    loginFail: number;
    loginLocked: number;
    rateLimited: number;
  };
  topEmployees: Array<{
    employeeNo: string;
    userName: string | null;
    failCount: number;
    ipCount: number;
    lastAt: string;
  }>;
  topIps: Array<{
    ip: string;
    failCount: number;
    employeeCount: number;
    firstAt: string;
    lastAt: string;
    multiAccountSuspect: boolean;
  }>;
  lockedUsers: Array<{
    userId: string;
    employeeNo: string;
    name: string;
    roleName: string;
    departmentName: string | null;
    failedLoginCount: number;
    lockedUntil: string;
    remainingMinutes: number;
    lastFailIp: string | null;
  }>;
};

type LockedUserRow = SecuritySummaryView['lockedUsers'][number];
type TopEmployeeRow = SecuritySummaryView['topEmployees'][number];
type TopIpRow = SecuritySummaryView['topIps'][number];

const STAT_CARD_STYLE = {
  border: '1px solid #f0f0f0',
  borderRadius: 6,
  padding: '12px 16px',
  background: '#fff',
  height: '100%',
} as const;

const RANK_PANEL_STYLE = {
  border: '1px solid #f0f0f0',
  borderRadius: 6,
  padding: 12,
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

export function SecurityAuditTab({
  onViewLogs,
}: {
  onViewLogs: (filter: SecurityLogFilter) => void;
}) {
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canUnlock = hasPermission(session?.user.permissions, 'OPERATION_LOG', 'UPDATE');

  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => [
    dayjs().subtract(7, 'day').startOf('day'),
    dayjs(),
  ]);
  const rangeRef = useRef(range);
  const [data, setData] = useState<SecuritySummaryView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    const [from, to] = rangeRef.current;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        from: from.toISOString(),
        to: to.toISOString(),
      });
      const res = await fetch(`/api/operation-logs/security-summary?${qs.toString()}`, {
        credentials: 'include',
      });
      const j = (await res.json().catch(() => null)) as {
        code?: number;
        message?: string;
        data?: SecuritySummaryView;
      } | null;
      if (!res.ok || !j || j.code !== 0 || !j.data) {
        throw new Error(j?.message || `请求失败 (${res.status})`);
      }
      if (seq !== requestSeqRef.current) return;
      setData(j.data);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      setError((e as Error).message || '加载安全审计数据失败');
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const unlock = useCallback(
    async (userId: string) => {
      setBusyUserId(userId);
      try {
        const res = await fetch('/api/operation-logs/security-unlock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ userId, clearIpLimit: true }),
        });
        const j = (await res.json().catch(() => null)) as {
          code?: number;
          message?: string;
        } | null;
        if (!res.ok || !j || j.code !== 0) {
          message.error(j?.message || '解锁失败');
          return;
        }
        message.success('已解锁');
        await load();
      } catch (e) {
        message.error((e as Error).message || '解锁失败');
      } finally {
        setBusyUserId(null);
      }
    },
    [load, message],
  );

  const lockedColumns = useMemo<TableColumnsType<LockedUserRow>>(() => {
    const cols: TableColumnsType<LockedUserRow> = [
      { title: '工号', dataIndex: 'employeeNo', width: 100 },
      { title: '姓名', dataIndex: 'name', width: 100 },
      {
        title: '角色',
        dataIndex: 'roleName',
        width: 120,
        render: (v: string) => v || '—',
      },
      {
        title: '部门',
        dataIndex: 'departmentName',
        width: 120,
        render: (v: string | null) => v || '—',
      },
      { title: '失败次数', dataIndex: 'failedLoginCount', width: 90 },
      {
        title: '锁定截止时间',
        dataIndex: 'lockedUntil',
        width: 160,
        render: (v: string) => formatDateTime(v),
      },
      {
        title: '剩余分钟',
        dataIndex: 'remainingMinutes',
        width: 100,
        render: (v: number) => `${v} 分钟`,
      },
      {
        title: '最近失败 IP',
        dataIndex: 'lastFailIp',
        width: 120,
        render: (v: string | null) => v || '—',
      },
    ];
    if (canUnlock) {
      cols.push({
        title: '操作',
        key: 'action',
        width: 100,
        render: (_, u) => (
          <Popconfirm
            title="确认立即解锁该账号？"
            okText="确认"
            cancelText="取消"
            onConfirm={() => unlock(u.userId)}
          >
            <Button size="small" type="link" loading={busyUserId === u.userId}>
              立即解锁
            </Button>
          </Popconfirm>
        ),
      });
    }
    return cols;
  }, [busyUserId, canUnlock, unlock]);

  const employeeColumns = useMemo<TableColumnsType<TopEmployeeRow>>(
    () => [
      {
        title: '工号',
        dataIndex: 'employeeNo',
        width: 140,
        render: (_, r) => (
          <Space size={4} wrap>
            <span>{r.employeeNo}</span>
            {r.userName ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {r.userName}
              </Typography.Text>
            ) : (
              <Tag style={{ marginInlineEnd: 0 }}>未注册工号</Tag>
            )}
          </Space>
        ),
      },
      { title: '失败次数', dataIndex: 'failCount', width: 80 },
      { title: '涉及 IP 数', dataIndex: 'ipCount', width: 90 },
      {
        title: '最近失败',
        dataIndex: 'lastAt',
        width: 150,
        render: (v: string) => formatDateTime(v),
      },
      {
        title: '操作',
        key: 'action',
        width: 60,
        render: (_, r) => (
          <Button
            type="link"
            size="small"
            onClick={() => onViewLogs({ entity: 'Auth', keyword: r.employeeNo })}
          >
            日志
          </Button>
        ),
      },
    ],
    [onViewLogs],
  );

  const ipColumns = useMemo<TableColumnsType<TopIpRow>>(
    () => [
      {
        title: 'IP',
        dataIndex: 'ip',
        width: 170,
        render: (_, r) => (
          <Space size={4} wrap>
            <span>{r.ip}</span>
            {r.multiAccountSuspect ? <Tag color="orange">一 IP 多账号</Tag> : null}
          </Space>
        ),
      },
      { title: '失败次数', dataIndex: 'failCount', width: 80 },
      { title: '尝试工号数', dataIndex: 'employeeCount', width: 90 },
      {
        title: '最近失败',
        dataIndex: 'lastAt',
        width: 150,
        render: (v: string) => formatDateTime(v),
      },
      {
        title: '操作',
        key: 'action',
        width: 60,
        render: (_, r) => (
          <Button
            type="link"
            size="small"
            onClick={() =>
              onViewLogs({
                ip: r.ip === '未知来源' ? undefined : r.ip,
                entity: 'Auth',
                status: 'FAILURE',
              })
            }
          >
            日志
          </Button>
        ),
      },
    ],
    [onViewLogs],
  );

  const stats = data?.stats;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0, maxWidth: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <DatePicker.RangePicker
          value={range}
          showTime
          allowClear={false}
          onChange={(v) => {
            if (v && v[0] && v[1]) {
              const next: [Dayjs, Dayjs] = [v[0], v[1]];
              rangeRef.current = next;
              setRange(next);
            }
          }}
        />
        <Button
          type="primary"
          icon={<SearchOutlined />}
          loading={loading}
          onClick={() => void load()}
        >
          查询
        </Button>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          title="安全审计数据加载失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}

      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="登录成功"
              value={stats?.loginSuccess ?? 0}
              styles={{ content: { color: '#52c41a' } }}
            />
          </div>
        </Col>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="登录失败"
              value={stats?.loginFail ?? 0}
              styles={{ content: { color: '#ff4d4f' } }}
            />
          </div>
        </Col>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="账号锁定"
              value={stats?.loginLocked ?? 0}
              styles={{ content: { color: '#fa8c16' } }}
            />
          </div>
        </Col>
        <Col xs={12} md={6}>
          <div style={STAT_CARD_STYLE}>
            <Statistic
              title="IP 限速拦截"
              value={stats?.rateLimited ?? 0}
              styles={{ content: { color: '#722ed1' } }}
            />
          </div>
        </Col>
      </Row>

      <Table<LockedUserRow>
        rowKey="userId"
        size="small"
        loading={loading}
        dataSource={data?.lockedUsers ?? []}
        columns={lockedColumns}
        scroll={{ x: 900 }}
        pagination={false}
        title={() => (
          <Space size={8}>
            <Typography.Text strong>当前锁定账号</Typography.Text>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              实时
            </Tag>
          </Space>
        )}
      />

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <div style={RANK_PANEL_STYLE}>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              失败尝试工号 Top 20
            </Typography.Title>
            <Table<TopEmployeeRow>
              rowKey="employeeNo"
              size="small"
              pagination={false}
              loading={loading}
              dataSource={data?.topEmployees ?? []}
              columns={employeeColumns}
              scroll={{ x: 520 }}
            />
          </div>
        </Col>
        <Col xs={24} lg={12}>
          <div style={RANK_PANEL_STYLE}>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              失败来源 IP Top 20
            </Typography.Title>
            <Table<TopIpRow>
              rowKey="ip"
              size="small"
              pagination={false}
              loading={loading}
              dataSource={data?.topIps ?? []}
              columns={ipColumns}
              scroll={{ x: 520 }}
            />
          </div>
        </Col>
      </Row>
    </div>
  );
}
