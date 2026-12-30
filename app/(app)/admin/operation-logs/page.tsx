'use client';

import { Suspense, useCallback, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Tabs } from 'antd';
import { Page } from '@/components/ui/page';
import { PageHeader } from '@/components/ui/page-header';
import { OperationLogsTab } from './_components/OperationLogsTab';
import { SecurityAuditTab } from './_components/SecurityAuditTab';
import { RetentionTab } from './_components/RetentionTab';

type LogPresetFilter = {
  preset?: string;
  keyword?: string;
  ip?: string;
  entity?: string;
  status?: string;
  requestId?: string;
  action?: string;
};

const TABS = new Set(['logs', 'security', 'retention']);

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const rawTab = sp.get('tab') ?? 'logs';
  const tab = TABS.has(rawTab) ? rawTab : 'logs';
  const [pendingFilter, setPendingFilter] = useState<LogPresetFilter | undefined>(() => {
    const fromUrl: LogPresetFilter = {};
    for (const k of ['preset', 'keyword', 'ip', 'entity', 'status', 'requestId', 'action'] as const) {
      const v = sp.get(k);
      if (v) (fromUrl as Record<string, string>)[k] = v;
    }
    return Object.keys(fromUrl).length > 0 ? fromUrl : undefined;
  });
  const consumeFilter = useCallback(() => setPendingFilter(undefined), []);

  return (
    <Page>
      <PageHeader title="审计日志" subtitle="业务操作流水、登录安全审计与日志归档留存管理" />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/operation-logs?tab=${k}`)}
        items={[
          {
            key: 'logs',
            label: '操作日志',
            children: (
              <OperationLogsTab
                initialFilter={pendingFilter}
                onConsumeInitialFilter={consumeFilter}
              />
            ),
          },
          {
            key: 'security',
            label: '安全审计',
            children: (
              <SecurityAuditTab
                onViewLogs={(f) => {
                  setPendingFilter(f);
                  router.replace('/admin/operation-logs?tab=logs');
                }}
              />
            ),
          },
          { key: 'retention', label: '留存治理', children: <RetentionTab /> },
        ]}
      />
    </Page>
  );
}

export default function OperationLogsPage() {
  return (
    <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}>
      <Inner />
    </Suspense>
  );
}
