import { Suspense, type ReactElement } from 'react';
import Link from 'next/link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tabs } from 'antd';
import AiUsagePage from '@/app/(app)/admin/ai-usage/page';
import { HookHarness, findByType } from '@/tests/helpers/hook-harness';

const navState = vi.hoisted(() => ({
  query: 'tab=policy',
  replace: vi.fn(),
}));

const sessionState = vi.hoisted(() => ({
  permissions: [
    { resource: 'AI_USAGE', actions: ['READ', 'UPDATE'] },
    { resource: 'OPERATION_LOG', actions: ['READ'] },
  ] as Array<{ resource: string; actions: string[] }>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: navState.replace }),
  useSearchParams: () => new URLSearchParams(navState.query),
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: 'u-1',
        roleCode: 'ADMIN',
        permissions: sessionState.permissions,
      },
    },
    status: 'authenticated',
  }),
}));

vi.mock('@/components/system/config-scope-panel', () => ({
  ConfigScopePanel: () => null,
}));

vi.mock('@/app/(app)/admin/ai-usage/_components/AiUsageOverviewTab', () => ({
  AiUsageOverviewTab: () => null,
}));

vi.mock('@/app/(app)/admin/ai-usage/_components/AiTasksTab', () => ({
  AiTasksTab: () => null,
}));

describe('/admin/ai-usage 策略 Tab 预算预警审计入口', () => {
  const mounted: Array<{ unmount: () => void }> = [];

  beforeEach(() => {
    navState.query = 'tab=policy';
    navState.replace.mockReset();
    sessionState.permissions = [
      { resource: 'AI_USAGE', actions: ['READ', 'UPDATE'] },
      { resource: 'OPERATION_LOG', actions: ['READ'] },
    ];
  });

  afterEach(() => {
    for (const item of mounted.splice(0)) item.unmount();
  });

  async function mountPolicyTab() {
    const outer = new HookHarness<Record<string, never>>(() => AiUsagePage(), {});
    await outer.flush();
    const suspenses = findByType(outer.tree, Suspense);
    expect(suspenses).toHaveLength(1);
    const innerEl = suspenses[0]!.props.children as ReactElement;
    expect(typeof innerEl.type).toBe('function');
    const inner = new HookHarness<Record<string, never>>(
      innerEl.type as (p: Record<string, never>) => unknown,
      {},
    );
    await inner.flush();
    mounted.push({
      unmount: () => {
        inner.unmount();
        outer.unmount();
      },
    });
    const tabs = findByType(inner.tree, Tabs);
    expect(tabs).toHaveLength(1);
    const items = (tabs[0]!.props.items ?? []) as Array<{ key: string; children: unknown }>;
    const policy = items.find((item) => item.key === 'policy');
    expect(policy).toBeDefined();
    return policy!.children;
  }

  it('有 OPERATION_LOG.READ 时渲染预算预警审计直达链接', async () => {
    const children = await mountPolicyTab();
    const links = findByType(children, Link);
    expect(links).toHaveLength(1);
    expect(links[0]!.props.href).toBe('/admin/operation-logs?tab=logs&action=AI_BUDGET_WARNING');
  });

  it('无 OPERATION_LOG.READ 时不渲染预算预警审计链接', async () => {
    sessionState.permissions = [{ resource: 'AI_USAGE', actions: ['READ'] }];
    const children = await mountPolicyTab();
    expect(findByType(children, Link)).toHaveLength(0);
  });
});
