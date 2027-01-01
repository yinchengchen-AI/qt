import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from 'antd';
import { PageHeader } from '@/components/ui/page-header';
import { EntityDeleteButton, type EntityDeleteButtonProps } from '@/components/business/entity-delete-button';
import { AttachmentList } from '@/components/file/attachment-list';
import { HookHarness, findByType } from '@/tests/helpers/hook-harness';
import { ROLE_PERMISSIONS } from '@/lib/shared/permissions';
import ContractDetailPage from '@/app/(app)/contracts/[id]/page';
import CustomerDetailPage from '@/app/(app)/customers/[id]/page';

vi.mock('@ant-design/pro-components', () => ({
  ProTable: () => null,
  ProCard: () => null,
  ProDescriptions: () => null,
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

vi.mock('@/lib/client/navigation', () => ({
  useGoBack: () => () => undefined,
}));

vi.mock('@/lib/client/use-action-call', () => ({
  useActionCall: () => ({ run: vi.fn(), loading: false }),
}));

vi.mock('@/lib/client/dict-client', () => ({
  useDict: () => [],
  useDictLabelMap: () => ({}),
}));

const navState = vi.hoisted(() => ({
  id: 'contract-1',
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: navState.id }),
  useRouter: () => ({
    push: navState.push,
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

const sessionState = vi.hoisted(() => ({
  id: 'admin-1',
  roleCode: 'ADMIN',
  permissions: [] as Array<{ resource: string; actions: string[] }>,
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: {
      user: {
        id: sessionState.id,
        name: '测试账号',
        employeeNo: 'T001',
        roleCode: sessionState.roleCode,
        permissions: sessionState.permissions,
      },
    },
    status: 'authenticated',
  }),
}));

const swrState = vi.hoisted(() => ({
  dataByKey: {} as Record<string, unknown>,
  mutate: vi.fn(),
}));

vi.mock('swr', () => ({
  default: (key: string | null) => {
    const data = key ? swrState.dataByKey[key] : undefined;
    return {
      data,
      error: undefined,
      isLoading: data === undefined,
      mutate: swrState.mutate,
    };
  },
}));

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function makeContexts(messageMock: Record<string, ReturnType<typeof vi.fn>>) {
  return new Map<unknown, unknown>([
    [
      'app-context',
      {
        message: messageMock,
        modal: { confirm: vi.fn(), error: vi.fn(), warning: vi.fn() },
        notification: {},
      },
    ],
  ]);
}

function makeContractFixture() {
  return {
    id: 'contract-1',
    contractNo: 'HT-2026-001',
    title: '年度技术服务合同',
    status: 'DRAFT',
    endDate: null,
    ownerUserId: 'owner-1',
    signerId: 'owner-1',
    customerName: '客户甲',
    totalAmount: '100000',
    attachments: [],
  };
}

function makeContractOverview() {
  return {
    deliverables: [],
    deliverableAttachments: [
      {
        id: 'att-1',
        name: '技术方案.pdf',
        mimeType: 'application/pdf',
        size: 2048,
        uploadedBy: 'owner-1',
        uploadedAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    invoices: [],
    payments: [],
    totals: {
      invoiceCount: 0,
      paymentCount: 0,
      totalAmount: '100000',
      invoicedAmount: '0',
      paidAmount: '0',
      billingStatus: 'NOT_STARTED',
      paymentStatus: 'NOT_STARTED',
    },
    warnings: { noInvoice: false, invoicePaymentGap: false },
    renewedFrom: null,
    renewals: [],
  };
}

function makeCustomerFixture(ownerUserId = 'owner-1') {
  return {
    id: 'customer-1',
    code: 'KH-001',
    name: '测试客户有限公司',
    shortName: '测试客户',
    unifiedSocialCreditCode: '91330100MA0000001X',
    customerType: 'ENTERPRISE',
    industry: null,
    sourceChannel: null,
    scale: null,
    contactName: '王经理',
    contactTitle: '经理',
    contactPhone: '13800000000',
    province: '浙江省',
    city: '杭州市',
    district: null,
    town: null,
    address: null,
    ownerUserId,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function mountPage(Component: () => unknown) {
  const messageMock = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  };
  const harness = new HookHarness<Record<string, never>>(
    () => Component(),
    {},
    { contexts: makeContexts(messageMock) },
  );
  return { harness, messageMock };
}

function headerActions(harness: HookHarness<Record<string, never>>): ReactNode {
  const headers = findByType(harness.tree, PageHeader);
  expect(headers).toHaveLength(1);
  return headers[0]!.props.actions as ReactNode;
}

function customerEntityButtons(actions: ReactNode) {
  return findByType(actions, EntityDeleteButton).map(
    (el) => el.props as unknown as EntityDeleteButtonProps,
  );
}

describe('合同与客户详情页 EntityDeleteButton 接入', () => {
  beforeEach(() => {
    navState.id = 'contract-1';
    navState.push.mockClear();
    swrState.mutate.mockClear();
    sessionState.id = 'admin-1';
    sessionState.roleCode = 'ADMIN';
    sessionState.permissions = ROLE_PERMISSIONS.ADMIN;
    swrState.dataByKey = {
      '/api/contracts/contract-1': makeContractFixture(),
      '/api/contracts/contract-1/overview': makeContractOverview(),
      '/api/customers/customer-1': makeCustomerFixture('owner-1'),
      '/api/customers/customer-1/overview': {
        totals: {
          contractCount: 0,
          invoiceCount: 0,
          paymentCount: 0,
          contractTotal: 0,
          invoicedTotal: 0,
          paidTotal: 0,
        },
        contracts: [],
        invoices: [],
        payments: [],
      },
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('合同页仅保留 isAdmin 入口并用 EntityDeleteButton 触发，删除成功跳转合同列表且保留图标按钮', async () => {
    navState.id = 'contract-1';
    const adminPage = mountPage(ContractDetailPage);
    await adminPage.harness.flush();
    let actions = headerActions(adminPage.harness);
    const deleteButtons = findByType(actions, EntityDeleteButton);
    expect(deleteButtons).toHaveLength(1);
    const props = deleteButtons[0]!.props as unknown as EntityDeleteButtonProps;
    expect(props.entity).toBe('contract');
    expect(props.id).toBe('contract-1');
    const triggerButton = findByType(props.children, Button);
    expect(triggerButton).toHaveLength(1);
    expect(triggerButton[0]!.props.danger).toBe(true);
    expect(textOf(triggerButton[0]!.props.children)).toContain('删除');
    props.onDeleted?.();
    expect(navState.push).toHaveBeenCalledWith('/contracts');
    adminPage.harness.unmount();

    sessionState.roleCode = 'OPS';
    sessionState.permissions = [{ resource: 'CONTRACT', actions: ['DELETE'] }];
    const opsPage = mountPage(ContractDetailPage);
    await opsPage.harness.flush();
    actions = headerActions(opsPage.harness);
    expect(findByType(actions, EntityDeleteButton)).toHaveLength(0);
    opsPage.harness.unmount();
  });

  it('合同页 DeliverablesTab 附件 customDelete 仍请求 /api/files/:id 并提示原成功文案', async () => {
    navState.id = 'contract-1';
    sessionState.roleCode = 'ADMIN';
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: 0, message: 'ok', data: { deleted: true } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const page = mountPage(ContractDetailPage);
    await page.harness.flush();
    const tabs = page.harness.tree
      ? findByType(page.harness.tree, (await import('antd')).Tabs)
      : [];
    const deliverablesTab = (
      tabs[0]!.props.items as Array<{ key: string; children: ReactNode }>
    ).find((item) => item.key === 'deliverables')!;
    expect(isValidElement(deliverablesTab.children)).toBe(true);
    const childEl = deliverablesTab.children as ReactElement<
      Record<string, unknown>,
      (props: Record<string, unknown>) => ReactNode
    >;
    const ChildComponent = childEl.type;
    const onRefresh = vi.fn();
    const childHarness = new HookHarness<Record<string, unknown>>(
      (props) => ChildComponent(props),
      { ...childEl.props, onRefresh },
      { contexts: makeContexts(page.messageMock) },
    );
    await childHarness.flush();

    const attachmentLists = findByType(childHarness.tree, AttachmentList);
    expect(attachmentLists).toHaveLength(1);
    const listProps = attachmentLists[0]!.props as unknown as {
      customDelete: (item: { id: string }) => Promise<void>;
    };
    await listProps.customDelete({ id: 'att-1' });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/files/att-1',
      expect.objectContaining({ method: 'DELETE', credentials: 'include' }),
    );
    expect(page.messageMock.success).toHaveBeenCalledWith('附件已删除');
    expect(onRefresh).toHaveBeenCalledTimes(1);
    childHarness.unmount();
    page.harness.unmount();
  });

  it('客户删除入口按 CUSTOMER.DELETE 与 SALES/EXPERT owner 规则显隐，且不改动 PDF/编辑按钮', async () => {
    navState.id = 'customer-1';
    const cases: Array<{
      label: string;
      roleCode: string;
      userId: string;
      ownerUserId: string;
      permissions: Array<{ resource: string; actions: string[] }>;
      expected: boolean;
    }> = [
      {
        label: 'ADMIN 默认有入口',
        roleCode: 'ADMIN',
        userId: 'admin-1',
        ownerUserId: 'other',
        permissions: [],
        expected: true,
      },
      {
        label: 'OPS 获授 CUSTOMER.DELETE 且非行级受限角色不受 owner 限制',
        roleCode: 'OPS',
        userId: 'ops-1',
        ownerUserId: 'other',
        permissions: [{ resource: 'CUSTOMER', actions: ['DELETE'] }],
        expected: true,
      },
      {
        label: 'FINANCE 无 CUSTOMER.DELETE 不显示',
        roleCode: 'FINANCE',
        userId: 'fin-1',
        ownerUserId: 'owner-1',
        permissions: [{ resource: 'CUSTOMER', actions: ['READ'] }],
        expected: false,
      },
      {
        label: 'SALES 获授 DELETE 且本人负责显示',
        roleCode: 'SALES',
        userId: 'sales-1',
        ownerUserId: 'sales-1',
        permissions: [{ resource: 'CUSTOMER', actions: ['DELETE'] }],
        expected: true,
      },
      {
        label: 'SALES 获授 DELETE 但非本人负责不显示',
        roleCode: 'SALES',
        userId: 'sales-1',
        ownerUserId: 'other',
        permissions: [{ resource: 'CUSTOMER', actions: ['DELETE'] }],
        expected: false,
      },
      {
        label: 'EXPERT 获授 DELETE 但非本人负责不显示',
        roleCode: 'EXPERT',
        userId: 'expert-1',
        ownerUserId: 'other',
        permissions: [{ resource: 'CUSTOMER', actions: ['DELETE'] }],
        expected: false,
      },
      {
        label: '负责人具备 EXPORT/UPDATE 时显示 PDF 与编辑（删除按钮仍不显示）',
        roleCode: 'SALES',
        userId: 'sales-1',
        ownerUserId: 'sales-1',
        permissions: [{ resource: 'CUSTOMER', actions: ['READ', 'EXPORT', 'UPDATE'] }],
        expected: false,
      },
    ];

    for (const item of cases) {
      navState.push.mockClear();
      sessionState.id = item.userId;
      sessionState.roleCode = item.roleCode;
      sessionState.permissions = item.permissions;
      swrState.dataByKey['/api/customers/customer-1'] = makeCustomerFixture(
        item.ownerUserId,
      );
      const { harness } = mountPage(CustomerDetailPage);
      await harness.flush();
      const actions = headerActions(harness);
      const buttons = customerEntityButtons(actions);
      expect(buttons, item.label).toHaveLength(item.expected ? 1 : 0);
      if (item.expected) {
        expect(buttons[0]!.entity).toBe('customer');
        expect(buttons[0]!.id).toBe('customer-1');
        expect(buttons[0]!.children).toBeUndefined();
        buttons[0]!.onDeleted?.();
        expect(navState.push).toHaveBeenCalledWith('/customers');
      }

      const texts = findByType(actions, Button).map((el) => textOf(el.props.children));
      const hasPerm = (resource: string, action: string) =>
        item.permissions.some((p) => p.resource === resource && p.actions.includes(action));
      expect(texts.includes('导出 PDF')).toBe(hasPerm('CUSTOMER', 'EXPORT'));
      expect(texts.includes('编辑')).toBe(
        hasPerm('CUSTOMER', 'UPDATE') && (item.roleCode === 'ADMIN' || item.ownerUserId === item.userId),
      );
      harness.unmount();
    }
  });
});
