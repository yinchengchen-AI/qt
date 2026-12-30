'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Tabs } from 'antd';
import { useSession } from 'next-auth/react';
import { Page } from '@/components/ui/page';
import { PageHeader } from '@/components/ui/page-header';
import { ErrorBox } from '@/components/ui/callout';
import { ConfigScopePanel } from '@/components/system/config-scope-panel';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { AiUsageOverviewTab } from './_components/AiUsageOverviewTab';
import { AiTasksTab } from './_components/AiTasksTab';

const VALID = new Set(['overview', 'tasks', 'policy']);

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { data: session } = useSession();
  const perms = session?.user?.permissions ?? [];
  const canRead = perms.some(
    (p) => p.resource === RESOURCE.AI_USAGE && p.actions.includes(ACTION.READ),
  );
  const canUpdateAi = perms.some(
    (p) => p.resource === RESOURCE.AI_USAGE && p.actions.includes(ACTION.UPDATE),
  );
  const canReadOperationLog = perms.some(
    (p) => p.resource === RESOURCE.OPERATION_LOG && p.actions.includes(ACTION.READ),
  );
  const raw = sp.get('tab') ?? 'overview';
  const tab = VALID.has(raw) ? raw : 'overview';

  if (session && !canRead) {
    return (
      <Page>
        <PageHeader title="AI 用量与任务" />
        <ErrorBox title="无权限">
          当前账号没有查看 AI 用量与任务的权限，请联系管理员授权
        </ErrorBox>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="AI 用量与任务"
        subtitle="AI 成本与用量趋势、异步任务队列监控和在线运行策略"
      />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/ai-usage?tab=${k}`)}
        items={[
          { key: 'overview', label: '用量看板', children: <AiUsageOverviewTab /> },
          { key: 'tasks', label: '任务队列', children: <AiTasksTab /> },
          {
            key: 'policy',
            label: 'AI 策略',
            children: (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
                {canReadOperationLog ? (
                  <Link href="/admin/operation-logs?tab=logs&action=AI_BUDGET_WARNING">
                    查看预算预警审计记录
                  </Link>
                ) : null}
                <ConfigScopePanel scope="ai" readOnly={!canUpdateAi} />
              </div>
            ),
          },
        ]}
      />
    </Page>
  );
}

export default function AiUsagePage() {
  return (
    <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}>
      <Inner />
    </Suspense>
  );
}
