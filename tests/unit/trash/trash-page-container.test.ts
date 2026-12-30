import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Spin, Tabs } from 'antd';
import { ErrorBox } from '@/components/ui/callout';
import { HookHarness, findByType } from '@/tests/helpers/hook-harness';
import { BusinessTrashTab } from '@/app/(app)/admin/trash/_components/BusinessTrashTab';
import LegacyAdminMessagesPage from '@/app/(app)/admin/messages/page';

vi.mock('@ant-design/pro-components', () => ({
  ProTable: () => null,
  ProCard: () => null,
  ProDescriptions: () => null,
}));

vi.mock('swr', () => ({
  default: () => ({
    data: undefined,
    error: undefined,
    isLoading: true,
    mutate: vi.fn(),
  }),
}));

vi.mock('@/lib/client/use-breakpoint', () => ({
  useResponsive: () => ({
    bp: null,
    md: true,
    sm: true,
    lg: true,
    isMobile: false,
    isPhone: false,
  }),
}));

const navState = vi.hoisted(() => ({
  query: 'tab=business',
  replace: vi.fn(),
}));

vi.mock('next/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/navigation')>();
  return {
    ...actual,
    useRouter: () => ({
      replace: navState.replace,
      push: vi.fn(),
      back: vi.fn(),
      prefetch: vi.fn(),
    }),
    useSearchParams: () => new URLSearchParams(navState.query),
  };
});

const sessionState = vi.hoisted(() => ({
  status: 'authenticated',
  data: {
    user: {
      id: 'u-admin',
      roleCode: 'ADMIN',
      permissions: [{ resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] }],
    },
  } as { user: { id: string; roleCode: string; permissions: Array<{ resource: string; actions: string[] }> } } | null,
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: sessionState.data, status: sessionState.status }),
}));

type TrashPageModule = {
  default: () => unknown;
};

async function loadTrashPage(): Promise<TrashPageModule> {
  let mod: TrashPageModule | null = null;
  try {
    mod = await import('@/app/(app)/admin/trash/page');
  } catch {
    mod = null;
  }
  expect(mod, '回收与归档容器 page.tsx 应可加载').not.toBeNull();
  return mod as TrashPageModule;
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function appContext() {
  return new Map<unknown, unknown>([
    [
      'app-context',
      {
        message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
        modal: { confirm: vi.fn() },
        notification: {},
      },
    ],
  ]);
}

async function mountInnerContainer(PageComponent: () => unknown) {
  const contexts = appContext();
  const outer = new HookHarness<Record<string, never>>(
    () => PageComponent(),
    {},
    { contexts },
  );
  await outer.flush();
  const suspenseChild = (outer.tree as { props?: { children?: unknown } } | null)?.props
    ?.children;
  expect(isValidElement(suspenseChild), 'TrashPage 应以 Suspense 包裹 Inner').toBe(true);
  const innerType = (suspenseChild as ReactElement).type as (props: unknown) => unknown;
  const inner = new HookHarness<Record<string, never>>(
    () => innerType({}),
    {},
    { contexts },
  );
  await inner.flush();
  return {
    inner,
    unmount: () => {
      inner.unmount();
      outer.unmount();
    },
  };
}

describe('/admin/trash 三 Tab 容器与 /admin/messages 重定向', () => {
  beforeEach(() => {
    navState.query = 'tab=business';
    navState.replace.mockClear();
    sessionState.status = 'authenticated';
    sessionState.data = {
      user: {
        id: 'u-admin',
        roleCode: 'ADMIN',
        permissions: [{ resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] }],
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {
            list: [],
            total: 0,
            page: 1,
            pageSize: 20,
            counts: { Customer: 0, Contract: 0, Attachment: 0, Announcement: 0 },
          },
        }),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('识别 business/archive/msg-recycle，非法 tab 回退 business，切换用 router.replace 同步 URL', async () => {
    const mod = await loadTrashPage();
    const cases: Array<[string, string]> = [
      ['tab=business', 'business'],
      ['tab=archive', 'archive'],
      ['tab=msg-recycle', 'msg-recycle'],
      ['tab=unknown', 'business'],
      ['', 'business'],
    ];

    for (const [query, expectedKey] of cases) {
      navState.query = query;
      let tree: unknown = null;
      let renderError: unknown;
      try {
        const mounted = await mountInnerContainer(mod.default);
        tree = mounted.inner.tree;
        mounted.unmount();
      } catch (error) {
        renderError = error;
      }
      expect(renderError).toBeUndefined();
      const tabs = findByType(tree, Tabs);
      expect(tabs).toHaveLength(1);
      const props = tabs[0]!.props as unknown as {
        activeKey: string;
        onChange: (key: string) => void;
        items: Array<{ key: string; label: ReactNode }>;
      };
      expect(props.activeKey).toBe(expectedKey);
      expect(props.items.map((item) => item.key)).toEqual([
        'business',
        'archive',
        'msg-recycle',
      ]);
      expect(props.items.map((item) => textOf(item.label))).toEqual([
        '业务回收站',
        '消息归档',
        '消息回收',
      ]);
    }

    navState.query = 'tab=business';
    const mounted = await mountInnerContainer(mod.default);
    const tabs = findByType(mounted.inner.tree, Tabs)[0]!.props as unknown as {
      onChange: (key: string) => void;
    };
    tabs.onChange('archive');
    expect(navState.replace).toHaveBeenCalledWith('/admin/trash?tab=archive');
    tabs.onChange('msg-recycle');
    expect(navState.replace).toHaveBeenCalledWith('/admin/trash?tab=msg-recycle');
    mounted.unmount();
  });

  it('session 加载中不抢跑子面板；已登录无 SYSTEM_DATA.READ 时显示 ErrorBox 兜底', async () => {
    const mod = await loadTrashPage();
    sessionState.status = 'loading';
    sessionState.data = null;
    let mounted: Awaited<ReturnType<typeof mountInnerContainer>>;
    try {
      mounted = await mountInnerContainer(mod.default);
    } catch (error) {
      expect(error).toBeUndefined();
      return;
    }
    expect(findByType(mounted.inner.tree, Tabs)).toHaveLength(0);
    expect(findByType(mounted.inner.tree, Spin)).toHaveLength(1);
    mounted.unmount();

    sessionState.status = 'authenticated';
    sessionState.data = {
      user: { id: 'u-no-read', roleCode: 'SALES', permissions: [] },
    };
    const forbidden = await mountInnerContainer(mod.default);
    expect(findByType(forbidden.inner.tree, Tabs)).toHaveLength(0);
    expect(findByType(forbidden.inner.tree, ErrorBox)).toHaveLength(1);
    forbidden.unmount();
  });

  it('BusinessTrashTab 类型 Select 保持全部类型/客户/合同/附件/公告且绝无发票回款', async () => {
    const harness = new HookHarness<Record<string, never>>(
      () => BusinessTrashTab(),
      {},
      { contexts: appContext() },
    );
    await harness.flush();
    const selects = findByType(harness.tree, 'div');
    expect(selects.length).toBeGreaterThan(0);
    const { Select } = await import('antd');
    const selectEls = findByType(harness.tree, Select);
    expect(selectEls).toHaveLength(1);
    const props = selectEls[0]!.props as unknown as {
      'aria-label'?: string;
      placeholder?: string;
      options: Array<{ value: string; label: string }>;
    };
    expect(props['aria-label']).toBe('回收类型筛选');
    expect(props.placeholder).toBeUndefined();
    expect(props.options.map((option) => option.label)).toEqual([
      '全部类型',
      '客户',
      '合同',
      '附件',
      '公告',
    ]);
    for (const label of props.options.map((option) => option.label)) {
      expect(label).not.toBe('发票');
      expect(label).not.toBe('回款');
    }
    harness.unmount();
  });

  it('/admin/messages 调用真实 Next redirect 到 /admin/trash?tab=archive（307 replace）', () => {
    let digest: string | undefined;
    try {
      LegacyAdminMessagesPage();
    } catch (error) {
      digest = (error as { digest?: string } | null)?.digest;
    }
    expect(digest).toBe('NEXT_REDIRECT;replace;/admin/trash?tab=archive;307;');
  });
});
