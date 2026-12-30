'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Spin, Tabs } from 'antd';
import { ErrorBox } from '@/components/ui/callout';
import { Page } from '@/components/ui/page';
import { PageHeader } from '@/components/ui/page-header';
import { BusinessTrashTab } from './_components/BusinessTrashTab';
import {
  MessageArchivePanel,
  MessageRecyclePanel,
} from './_components/MessageAdminPanels';
import { hasPermissionAction } from './_components/message-admin-helpers';

const VALID_TABS = new Set(['business', 'archive', 'msg-recycle']);
const TITLE = '回收与归档';
const SUBTITLE = '已删除业务数据的恢复，以及全公司消息归档与回收站的生命周期管理';

function Inner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { data: session, status } = useSession();
  const raw = sp.get('tab') ?? 'business';
  const tab = VALID_TABS.has(raw) ? raw : 'business';

  if (status === 'loading' && !session) {
    return (
      <Page>
        <PageHeader title={TITLE} subtitle={SUBTITLE} />
        <div style={{ padding: 48, textAlign: 'center' }}>
          <Spin />
        </div>
      </Page>
    );
  }

  const permissions = session?.user.permissions ?? [];
  if (session && !hasPermissionAction(permissions, 'SYSTEM_DATA', 'READ')) {
    return (
      <Page>
        <PageHeader title={TITLE} subtitle={SUBTITLE} />
        <ErrorBox title="无权限访问">
          当前账号没有访问回收与归档的权限，请联系管理员授权
        </ErrorBox>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title={TITLE} subtitle={SUBTITLE} />
      <Tabs
        activeKey={tab}
        onChange={(key) => router.replace(`/admin/trash?tab=${key}`)}
        items={[
          { key: 'business', label: '业务回收站', children: <BusinessTrashTab /> },
          { key: 'archive', label: '消息归档', children: <MessageArchivePanel /> },
          {
            key: 'msg-recycle',
            label: '消息回收',
            children: <MessageRecyclePanel />,
          },
        ]}
      />
    </Page>
  );
}

export default function TrashPage() {
  return (
    <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}>
      <Inner />
    </Suspense>
  );
}
