import {
  cloneElement,
  createElement,
  isValidElement,
  type ElementType,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import dayjs from 'dayjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  App as AntdApp,
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Input,
  Modal,
  Select,
  Table,
  type ModalProps,
} from 'antd';
import EntityDeleteButton, {
  EntityDeleteButton as NamedEntityDeleteButton,
  type EntityDeleteButtonProps,
} from '@/components/business/entity-delete-button';
import { BusinessTrashTab } from '@/app/(app)/admin/trash/_components/BusinessTrashTab';
import { HookHarness, findByType } from '@/tests/helpers/hook-harness';
import {
  TRASH_ENTITY_TYPES,
  buildRestoreRequestItems,
  buildTrashListUrl,
  canSubmitRestore,
  canSubmitRestoreBatch,
  createRestoreFormState,
  restoreItemKey,
  type TrashItemView,
  type TrashPreflightView,
} from '@/lib/shared/trash-restore-form';

const sessionMockState = vi.hoisted(() => ({
  permissions: [
    { resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] },
  ] as Array<{ resource: string; actions: string[] }>,
}));

vi.mock('next-auth/react', () => ({
  useSession: () => ({
    data: { user: { permissions: sessionMockState.permissions } },
    status: 'authenticated',
  }),
}));

describe('恢复表单提交校验 canSubmitRestore', () => {
  const conflictItem = {
    canRestore: true,
    conflicts: [{ field: 'contractNo', currentValue: 'HT-1', suggestedValue: 'HT-1-R' }],
  };

  it('有冲突时必须填写非空 overrides.contractNo', () => {
    expect(canSubmitRestore(conflictItem, {})).toBe(false);
    expect(canSubmitRestore(conflictItem, { contractNo: 'HT-1-R' })).toBe(true);
    expect(canSubmitRestore(conflictItem, { contractNo: '   ' })).toBe(false);
  });

  it('信用代码冲突允许显式置空字符串，但必须显式给出该字段；无冲突无父级阻碍直接可提交', () => {
    const ccItem = {
      canRestore: true,
      conflicts: [
        { field: 'unifiedSocialCreditCode', currentValue: '91330100X', suggestedValue: '' },
      ],
    };
    expect(canSubmitRestore(ccItem, {})).toBe(false);
    expect(canSubmitRestore(ccItem, { unifiedSocialCreditCode: '' })).toBe(true);
    expect(canSubmitRestore({ canRestore: true, conflicts: [], requiresParentRestore: false }, {})).toBe(true);
    expect(canSubmitRestore({ canRestore: true, conflicts: [], requiresParentRestore: true }, {})).toBe(false);
  });

  it('不可恢复项始终不可提交；连带父级仅在勾选后放行', () => {
    expect(
      canSubmitRestore(
        { canRestore: false, conflicts: [], requiresParentRestore: true },
        {},
        true,
      ),
    ).toBe(false);
    expect(
      canSubmitRestore(
        { canRestore: true, conflicts: [], requiresParentRestore: true },
        {},
        true,
      ),
    ).toBe(true);
  });
});

function makePreflightItem(
  overrides: Partial<TrashPreflightView> & Pick<TrashPreflightView, 'entityType' | 'id'>,
): TrashPreflightView {
  return {
    label: `${overrides.entityType}-${overrides.id}`,
    canRestore: true,
    conflicts: [],
    ...overrides,
  };
}

describe('恢复预检表单状态与批量可提交判断', () => {
  const preflightList: TrashPreflightView[] = [
    makePreflightItem({
      entityType: 'Customer',
      id: 'c-1',
      label: '客户甲',
      conflicts: [
        {
          field: 'unifiedSocialCreditCode',
          label: '统一社会信用代码',
          currentValue: '91330100AAA',
          suggestedValue: '',
        },
      ],
    }),
    makePreflightItem({
      entityType: 'Contract',
      id: 'k-1',
      label: '合同一',
      requiresParentRestore: true,
      parent: { entityType: 'Customer', id: 'c-2', label: '客户乙', isDeleted: true },
      conflicts: [
        {
          field: 'contractNo',
          label: '合同编号',
          currentValue: 'HT-1',
          suggestedValue: 'HT-1-R',
        },
      ],
    }),
    makePreflightItem({
      entityType: 'Attachment',
      id: 'a-1',
      canRestore: false,
      error: '记录未处于回收站状态',
    }),
  ];

  it('用 entityType:id 作为键，初始化冲突建议值（含空信用代码）与父级连带勾选', () => {
    expect(restoreItemKey('Contract', 'k-1')).toBe('Contract:k-1');
    const state = createRestoreFormState(preflightList);
    expect(state.overridesMap['Customer:c-1']).toEqual({ unifiedSocialCreditCode: '' });
    expect(
      Object.prototype.hasOwnProperty.call(
        state.overridesMap['Customer:c-1'],
        'unifiedSocialCreditCode',
      ),
    ).toBe(true);
    expect(state.overridesMap['Contract:k-1']).toEqual({ contractNo: 'HT-1-R' });
    expect(state.overridesMap['Attachment:a-1']).toEqual({});
    expect(state.parentChecks['Contract:k-1']).toBe(true);
    expect(state.parentChecks['Customer:c-1']).toBe(false);
  });

  it('空列表或全部不可恢复时批量不可提交；部分不可恢复不影响其余合法项提交', () => {
    const base = createRestoreFormState(preflightList);
    expect(canSubmitRestoreBatch([], {}, {})).toBe(false);
    expect(
      canSubmitRestoreBatch(
        preflightList.map((item) => ({ ...item, canRestore: false })),
        base.overridesMap,
        base.parentChecks,
      ),
    ).toBe(false);
    expect(
      canSubmitRestoreBatch(preflightList, base.overridesMap, base.parentChecks),
    ).toBe(true);
  });

  it('任一可恢复项冲突未填或连带父级未勾选时禁用整批提交', () => {
    const base = createRestoreFormState(preflightList);
    expect(
      canSubmitRestoreBatch(
        preflightList,
        { ...base.overridesMap, 'Contract:k-1': { contractNo: '  ' } },
        base.parentChecks,
      ),
    ).toBe(false);
    expect(
      canSubmitRestoreBatch(preflightList, base.overridesMap, {
        ...base.parentChecks,
        'Contract:k-1': false,
      }),
    ).toBe(false);
  });
});

describe('恢复请求参数构造 buildRestoreRequestItems', () => {
  it('合同号冲突传 trim 后的非空编号，信用代码冲突传空串用于清除', () => {
    const list: TrashPreflightView[] = [
      makePreflightItem({
        entityType: 'Contract',
        id: 'k-1',
        conflicts: [
          { field: 'contractNo', label: '合同编号', currentValue: 'HT-1', suggestedValue: 'HT-1-R' },
        ],
      }),
      makePreflightItem({
        entityType: 'Customer',
        id: 'c-1',
        conflicts: [
          {
            field: 'unifiedSocialCreditCode',
            label: '统一社会信用代码',
            currentValue: '91330100AAA',
            suggestedValue: '',
          },
        ],
      }),
    ];
    const items = buildRestoreRequestItems(
      list,
      {
        'Contract:k-1': { contractNo: '  HT-9-R  ' },
        'Customer:c-1': { unifiedSocialCreditCode: '  ' },
      },
      {},
    );
    expect(items).toEqual([
      {
        entityType: 'Contract',
        id: 'k-1',
        overrides: { contractNo: 'HT-9-R' },
      },
      {
        entityType: 'Customer',
        id: 'c-1',
        overrides: { unifiedSocialCreditCode: '' },
      },
    ]);
    expect(
      canSubmitRestore(list[0]!, { contractNo: items[0]!.overrides?.contractNo ?? '' }),
    ).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(items[1]!.overrides!, 'unifiedSocialCreditCode'),
    ).toBe(true);
  });

  it('无冲突项不发送伪造的 contractNo 空串或其它无关 overrides，且排除不可恢复项', () => {
    const list: TrashPreflightView[] = [
      makePreflightItem({ entityType: 'Attachment', id: 'a-1' }),
      makePreflightItem({ entityType: 'Announcement', id: 'n-1' }),
      makePreflightItem({
        entityType: 'Contract',
        id: 'blocked-1',
        canRestore: false,
        conflicts: [
          { field: 'contractNo', label: '合同编号', currentValue: 'HT-X', suggestedValue: 'HT-X-R' },
        ],
      }),
    ];
    const items = buildRestoreRequestItems(
      list,
      {
        'Attachment:a-1': { contractNo: '   ' },
        'Announcement:n-1': { unifiedSocialCreditCode: 'SHOULD-NOT-LEAK' },
        'Contract:blocked-1': { contractNo: 'SHOULD-NOT-RESTORE' },
      },
      {},
    );
    expect(items).toEqual([
      { entityType: 'Attachment', id: 'a-1' },
      { entityType: 'Announcement', id: 'n-1' },
    ]);
  });

  it('restoreWithParent 仅在要求连带父级时发送且与勾选一致，未勾选被 canSubmitRestore 拦截', () => {
    const parentItem = makePreflightItem({
      entityType: 'Contract',
      id: 'k-parent',
      requiresParentRestore: true,
      parent: { entityType: 'Customer', id: 'c-parent', label: '父客户', isDeleted: true },
    });
    const normalItem = makePreflightItem({ entityType: 'Attachment', id: 'a-normal' });
    const key = restoreItemKey(parentItem.entityType, parentItem.id);

    const checkedItems = buildRestoreRequestItems([parentItem, normalItem], {}, { [key]: true });
    expect(checkedItems).toEqual([
      { entityType: 'Contract', id: 'k-parent', restoreWithParent: true },
      { entityType: 'Attachment', id: 'a-normal' },
    ]);
    expect(canSubmitRestoreBatch([parentItem, normalItem], {}, { [key]: true })).toBe(true);

    const uncheckedItems = buildRestoreRequestItems([parentItem], {}, { [key]: false });
    expect(uncheckedItems).toEqual([
      { entityType: 'Contract', id: 'k-parent', restoreWithParent: false },
    ]);
    expect(canSubmitRestore(parentItem, {}, uncheckedItems[0]!.restoreWithParent)).toBe(false);
    expect(canSubmitRestoreBatch([parentItem], {}, { [key]: false })).toBe(false);
  });
});

describe('回收站列表查询与合规实体范围', () => {
  it('实体范围只包含客户、合同、附件、公告四类，不含发票或回款', () => {
    expect(TRASH_ENTITY_TYPES).toEqual(['Customer', 'Contract', 'Attachment', 'Announcement']);
  });

  it('按筛选构造 GET 查询参数，空类型与空关键词不拼入 query', () => {
    const allUrl = new URL(
      buildTrashListUrl({ entityType: '', keyword: '   ', page: 2, pageSize: 50 }),
      'http://localhost',
    );
    expect(allUrl.pathname).toBe('/api/admin/trash');
    expect(allUrl.searchParams.get('entityType')).toBeNull();
    expect(allUrl.searchParams.get('keyword')).toBeNull();
    expect(allUrl.searchParams.get('page')).toBe('2');
    expect(allUrl.searchParams.get('pageSize')).toBe('50');

    const filteredUrl = new URL(
      buildTrashListUrl({
        entityType: 'Contract',
        keyword: '  HT 100  ',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-31T23:59:59.999Z',
        page: 1,
        pageSize: 20,
      }),
      'http://localhost',
    );
    expect(Object.fromEntries(filteredUrl.searchParams.entries())).toEqual({
      entityType: 'Contract',
      keyword: 'HT 100',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
      page: '1',
      pageSize: '20',
    });
  });
});

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function apiResponse(payload: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => payload } as unknown as Response;
}

function renderStaticWithCleanConsole(node: ReactNode): string {
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const html = renderToStaticMarkup(createElement(AntdApp, null, node));
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    return html;
  } finally {
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  }
}

function withoutModalPortals(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(withoutModalPortals);
  if (!isValidElement<Record<string, unknown>>(node)) return node;
  if (node.type === Modal) return null;
  const children = node.props.children;
  if (Array.isArray(children)) {
    return createElement(
      node.type as ElementType,
      { ...node.props, key: node.key },
      ...children.map(withoutModalPortals),
    );
  }
  return node;
}

function mountDeleteButton(props: Partial<EntityDeleteButtonProps> = {}) {
  const messageMock = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  };
  const contexts = new Map<unknown, unknown>([
    ['app-context', { message: messageMock, modal: {}, notification: {} }],
  ]);
  const onDeleted = vi.fn();
  const fullProps: EntityDeleteButtonProps = {
    entity: 'contract',
    id: 'contract-1',
    onDeleted,
    ...props,
  };
  const harness = new HookHarness<EntityDeleteButtonProps>(
    (p) => EntityDeleteButton(p),
    fullProps,
    { contexts },
  );
  return { harness, messageMock, onDeleted };
}

function singleDeleteModal(harness: HookHarness<EntityDeleteButtonProps>): ModalProps {
  const modals = findByType(harness.tree, Modal);
  expect(modals).toHaveLength(1);
  return modals[0]!.props as unknown as ModalProps;
}

async function openDeleteModal(harness: HookHarness<EntityDeleteButtonProps>): Promise<ModalProps> {
  const buttons = findByType(harness.tree, Button);
  expect(buttons.length).toBeGreaterThan(0);
  (buttons[0]!.props.onClick as () => void)();
  await harness.flush();
  return singleDeleteModal(harness);
}

function checkboxesOf(modalProps: ModalProps) {
  return findByType(modalProps.children, Checkbox).map((el) => {
    const props = el.props as unknown as {
      checked?: boolean;
      children?: ReactNode;
      onChange: (e: { target: { checked: boolean } }) => void;
    };
    return { ...props, text: textOf(props.children) };
  });
}

function reasonInputOf(modalProps: ModalProps) {
  const areas = findByType(modalProps.children, Input.TextArea);
  expect(areas).toHaveLength(1);
  return areas[0]!.props as unknown as {
    value: string;
    rows: number;
    maxLength: number;
    showCount: boolean;
    onChange: (e: { target: { value: string } }) => void;
  };
}

async function confirmDelete(harness: HookHarness<EntityDeleteButtonProps>): Promise<void> {
  const modalProps = singleDeleteModal(harness);
  (modalProps.onOk as (() => void) | undefined)?.();
  await harness.flush();
}

describe('EntityDeleteButton 删除预检与安全删除', () => {
  const contractPrecheck = {
    attachments: 2,
    draftInvoices: 1,
    plannedPayments: 3,
    blocking: [] as Array<{ label: string; count: number }>,
    canDeleteDirectly: false,
    canCascadeDelete: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('具名导出与默认导出一致；默认按钮先预检，按勾选与 trim 原因 DELETE 后回调 onDeleted', async () => {
    expect(NamedEntityDeleteButton).toBe(EntityDeleteButton);
    const deleteBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method || init.method === 'GET') {
        expect(url).toBe('/api/contracts/contract-1/delete-precheck');
        expect(init?.credentials).toBe('include');
        return apiResponse({ code: 0, data: contractPrecheck });
      }
      expect(url).toBe('/api/contracts/contract-1');
      expect(init.method).toBe('DELETE');
      expect(init.credentials).toBe('include');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
      deleteBodies.push(JSON.parse(String(init.body)));
      return apiResponse({ code: 0, data: { id: 'contract-1', deletedAt: '2026-12-29T00:00:00.000Z' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness, messageMock, onDeleted } = mountDeleteButton();
    await harness.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    const trigger = findByType(harness.tree, Button)[0]!;
    expect(trigger.props.danger).toBe(true);
    expect(trigger.props.size).toBeUndefined();

    const opened = await openDeleteModal(harness);
    expect(opened.open).toBe(true);
    expect(opened.title).toBe('删除确认');
    expect(opened.okText).toBe('确认删除');
    expect(opened.okButtonProps?.danger).toBe(true);
    expect(opened.okButtonProps?.disabled).toBe(false);
    expect((opened as Record<string, unknown>).maskClosable).toBeUndefined();

    const initialChecks = checkboxesOf(opened);
    expect(initialChecks).toHaveLength(2);
    expect(initialChecks.map((c) => c.checked)).toEqual([true, true]);
    expect(initialChecks[0]!.text).toContain('一并删除 2 个附件');
    expect(initialChecks[1]!.text).toContain('一并删除 1 份草稿发票与 3 条回款计划');

    initialChecks[0]!.onChange({ target: { checked: false } });
    await harness.flush();
    reasonInputOf(singleDeleteModal(harness)).onChange({ target: { value: '  误建合同  ' } });
    await harness.flush();
    expect(singleDeleteModal(harness).okButtonProps?.disabled).toBe(false);

    await confirmDelete(harness);
    expect(deleteBodies).toEqual([
      { reason: '误建合同', includeAttachments: false, includeDrafts: true },
    ]);
    expect(messageMock.success).toHaveBeenCalledWith('已删除，可在系统 → 回收与归档中恢复');
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(singleDeleteModal(harness).open).toBe(false);
    harness.unmount();
  });

  it('合同硬阻碍用 Alert title 展示并禁用确认，预检失败与网络异常不打开弹窗且复位 loading', async () => {
    const blockedPrecheck = {
      ...contractPrecheck,
      blocking: [
        { label: '已开票发票', count: 2 },
        { label: '已确认回款', count: 1 },
      ],
      canCascadeDelete: false,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(apiResponse({ code: 0, data: blockedPrecheck }))
      .mockResolvedValueOnce(apiResponse({ code: 403, message: '仅管理员可删除合同' }, false, 403))
      .mockRejectedValueOnce(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);

    const first = mountDeleteButton();
    await first.harness.flush();
    const blockedModal = await openDeleteModal(first.harness);
    expect(blockedModal.okButtonProps?.disabled).toBe(true);
    const alerts = findByType(blockedModal.children, Alert);
    expect(alerts.length).toBeGreaterThan(0);
    expect((alerts[0]!.props as Record<string, unknown>).message).toBeUndefined();
    expect((alerts[0]!.props as Record<string, unknown>).title).toBeTruthy();
    const html = renderStaticWithCleanConsole(blockedModal.children);
    expect(html).toContain('已开票发票');
    expect(html).toContain('2');
    expect(html).toContain('关闭流程');
    await confirmDelete(first.harness);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.harness.unmount();

    const forbidden = mountDeleteButton();
    await forbidden.harness.flush();
    const forbiddenModal = await openDeleteModal(forbidden.harness);
    expect(forbiddenModal.open).toBe(false);
    expect(forbidden.messageMock.error).toHaveBeenCalledWith('仅管理员可删除合同');
    const triggerAfterFailure = findByType(forbidden.harness.tree, Button)[0]!.props as {
      loading?: boolean;
    };
    expect(triggerAfterFailure.loading).toBe(false);
    forbidden.harness.unmount();

    const offline = mountDeleteButton();
    await offline.harness.flush();
    const offlineModal = await openDeleteModal(offline.harness);
    expect(offlineModal.open).toBe(false);
    expect(offline.messageMock.error).toHaveBeenCalledTimes(1);
    expect(findByType(offline.harness.tree, Button)[0]!.props.loading).toBe(false);
    offline.harness.unmount();
  });

  it('409 CASCADE_REQUIRED 重新拉 precheck 并保留弹窗，用户补勾后可再次提交成功', async () => {
    let precheckCalls = 0;
    let deleteCalls = 0;
    const deleteBodies: Array<{ includeAttachments?: boolean; includeDrafts?: boolean }> = [];
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        precheckCalls += 1;
        return apiResponse({
          code: 0,
          data: { ...contractPrecheck, attachments: precheckCalls === 1 ? 2 : 3 },
        });
      }
      deleteCalls += 1;
      const body = JSON.parse(String(init.body)) as {
        includeAttachments?: boolean;
        includeDrafts?: boolean;
      };
      deleteBodies.push(body);
      if (deleteCalls === 1) {
        return apiResponse(
          {
            code: 409,
            errorCode: 'CONFLICT',
            message: '请确认是否一并删除',
            details: { reason: 'CASCADE_REQUIRED' },
          },
          false,
          409,
        );
      }
      return apiResponse({ code: 0, data: { id: 'contract-1', deletedAt: '2026-12-29T00:00:00.000Z' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness, messageMock, onDeleted } = mountDeleteButton();
    await harness.flush();
    const opened = await openDeleteModal(harness);
    checkboxesOf(opened)[0]!.onChange({ target: { checked: false } });
    await harness.flush();
    await confirmDelete(harness);

    expect(precheckCalls).toBe(2);
    expect(deleteCalls).toBe(1);
    expect(messageMock.warning).toHaveBeenCalledWith('请先确认是否一并删除附件/草稿后再试');
    expect(messageMock.error).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(singleDeleteModal(harness).open).toBe(true);

    checkboxesOf(singleDeleteModal(harness))[0]!.onChange({ target: { checked: true } });
    await harness.flush();
    await confirmDelete(harness);

    expect(deleteCalls).toBe(2);
    expect(deleteBodies[0]).toMatchObject({ includeAttachments: false, includeDrafts: true });
    expect(deleteBodies[1]).toMatchObject({ includeAttachments: true, includeDrafts: true });
    expect(messageMock.success).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    harness.unmount();
  });

  it('自定义 children 通过 span 触发客户预检，canDelete=false 禁确认，删除只发送 reason', async () => {
    const customerPrecheck = {
      canDelete: true,
      blocking: [] as Array<{ label: string; count: number }>,
      closedContractCount: 4,
      message: '删除后信用代码将释放，4 份历史合同保留',
    };
    const deleteBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method || init.method === 'GET') {
        expect(url).toBe('/api/customers/cust-1/delete-precheck');
        return apiResponse({
          code: 0,
          data: customerPrecheck,
        });
      }
      expect(url).toBe('/api/customers/cust-1');
      deleteBodies.push(JSON.parse(String(init.body)));
      return apiResponse({ code: 0, data: { id: 'cust-1', deletedAt: '2026-12-29T00:00:00.000Z' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const customTrigger = createElement(Button, { danger: true }, '自定义删除入口');
    const { harness, onDeleted } = mountDeleteButton({
      entity: 'customer',
      id: 'cust-1',
      children: customTrigger,
    });
    await harness.flush();
    const spans = (harness.tree as { props?: { children?: ReactNode } }).props?.children;
    expect(spans).toBeTruthy();
    const wrapper = Array.isArray(spans) ? spans[0] : spans;
    expect(isValidElement(wrapper)).toBe(true);
    if (!isValidElement<{ style?: { display?: string }; onClick?: () => void; children?: ReactNode }>(wrapper)) {
      throw new Error('expected span trigger');
    }
    expect(wrapper.type).toBe('span');
    expect(wrapper.props.style?.display).toBe('inline-flex');
    wrapper.props.onClick?.();
    await harness.flush();

    const opened = singleDeleteModal(harness);
    expect(opened.open).toBe(true);
    expect(opened.okButtonProps?.disabled).toBe(false);
    expect(renderStaticWithCleanConsole(opened.children)).toContain(customerPrecheck.message);
    expect(findByType(opened.children, Checkbox)).toHaveLength(0);
    reasonInputOf(opened).onChange({ target: { value: '  客户停用  ' } });
    await harness.flush();
    await confirmDelete(harness);

    expect(deleteBodies).toEqual([{ reason: '客户停用' }]);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    harness.unmount();

    const blockedCustomerFetch = vi.fn(async () =>
      apiResponse({
        code: 0,
        data: {
          canDelete: false,
          blocking: [{ label: '进行中合同', count: 2 }],
          closedContractCount: 1,
          message: '存在 2 份进行中合同，不可删除',
        },
      }),
    );
    vi.stubGlobal('fetch', blockedCustomerFetch);
    const blocked = mountDeleteButton({ entity: 'customer', id: 'cust-2' });
    await blocked.harness.flush();
    const blockedModal = await openDeleteModal(blocked.harness);
    expect(blockedModal.okButtonProps?.disabled).toBe(true);
    const blockedHtml = renderStaticWithCleanConsole(blockedModal.children);
    expect(blockedHtml).toContain('存在 2 份进行中合同');
    expect(blockedHtml).toContain('进行中合同');
    await confirmDelete(blocked.harness);
    expect(blockedCustomerFetch).toHaveBeenCalledTimes(1);
    blocked.harness.unmount();
  });
});

type TrashTableColumn = {
  title?: ReactNode;
  key?: string | number;
  dataIndex?: string;
  render?: (value: unknown, record: TrashItemView, index: number) => ReactNode;
};

type TrashTableProps = {
  rowKey?: string;
  loading?: boolean;
  dataSource?: TrashItemView[];
  columns?: TrashTableColumn[];
  scroll?: { x?: number | string };
  rowSelection?: {
    selectedRowKeys?: Array<string | number>;
    onChange?: (keys: Array<string | number>) => void;
  };
  pagination?: {
    current?: number;
    pageSize?: number;
    total?: number;
    onChange?: (page: number, pageSize: number) => void;
  };
};

function makeTrashItem(
  overrides: Partial<TrashItemView> & Pick<TrashItemView, 'id' | 'entityType' | 'name'>,
): TrashItemView {
  return {
    codeLabel: `CODE-${overrides.id}`,
    statusText: '—',
    deletedAt: '2026-12-20T08:30:00.000Z',
    deletedBy: { name: '张三', employeeNo: 'E001' },
    reason: '误录入',
    parentDeleted: false,
    relationNote: '',
    ...overrides,
  };
}

function makeCounts(overrides: Partial<Record<TrashItemView['entityType'], number>> = {}) {
  return { Customer: 0, Contract: 0, Attachment: 0, Announcement: 0, ...overrides };
}

function mountBusinessTrashTab() {
  const messageMock = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
  const contexts = new Map<unknown, unknown>([
    ['app-context', { message: messageMock, modal: {}, notification: {} }],
  ]);
  const harness = new HookHarness<Record<string, never>>(
    () => BusinessTrashTab(),
    {},
    { contexts },
  );
  return { harness, messageMock };
}

function getTrashTableProps(harness: HookHarness<Record<string, never>>): TrashTableProps {
  const tables = findByType(harness.tree, Table);
  expect(tables).toHaveLength(1);
  return tables[0]!.props as unknown as TrashTableProps;
}

function getModalByTitle(
  harness: HookHarness<Record<string, never>>,
  title: string,
): ModalProps {
  const matches = findByType(harness.tree, Modal).filter((el) => el.props.title === title);
  expect(matches).toHaveLength(1);
  return matches[0]!.props as unknown as ModalProps;
}

function getButtonContaining(node: unknown, text: string) {
  const matches = findByType(node, Button).filter((el) =>
    textOf(el.props.children).includes(text),
  );
  expect(matches.length).toBeGreaterThan(0);
  return matches[0]!.props as unknown as {
    disabled?: boolean;
    loading?: boolean;
    onClick?: () => void;
  };
}

function getRowRestoreButton(harness: HookHarness<Record<string, never>>) {
  const tableProps = getTrashTableProps(harness);
  const actionColumn = (tableProps.columns ?? []).find((col) => col.title === '操作');
  expect(actionColumn?.render).toBeDefined();
  const firstRow = tableProps.dataSource?.[0];
  expect(firstRow).toBeDefined();
  const renderedAction = actionColumn!.render!(null, firstRow!, 0);
  const matches = findByType(renderedAction, Button).filter(
    (el) => textOf(el.props.children) === '恢复',
  );
  expect(matches).toHaveLength(1);
  return matches[0]!.props as unknown as { onClick?: () => void };
}

function expandStatelessComponents(node: unknown): ReactNode {
  if (Array.isArray(node)) return node.map(expandStatelessComponents);
  if (!isValidElement<Record<string, unknown>>(node)) return node as ReactNode;
  if (typeof node.type === 'function') {
    const renderFn = node.type as (props: Record<string, unknown>) => ReactNode;
    return expandStatelessComponents(renderFn(node.props));
  }
  return cloneElement(node, undefined, expandStatelessComponents(node.props.children));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('EntityDeleteButton 边界安全', () => {
  const precheckData = {
    attachments: 1,
    draftInvoices: 0,
    plannedPayments: 0,
    blocking: [],
    canDeleteDirectly: false,
    canCascadeDelete: true,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('预检在途期间目标 id 变化时丢弃旧预检结果，后续只操作新目标', async () => {
    const firstGate = deferred<Response>();
    const fetchedUrls: string[] = [];
    const deletedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!init?.method || init.method === 'GET') {
        fetchedUrls.push(url);
        if (fetchedUrls.length === 1) return firstGate.promise;
        return apiResponse({ code: 0, data: precheckData });
      }
      deletedUrls.push(url);
      return apiResponse({ code: 0, data: { id: 'contract-2', deletedAt: '2026-12-29T00:00:00.000Z' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness, onDeleted } = mountDeleteButton({ id: 'contract-1' });
    await harness.flush();
    (findByType(harness.tree, Button)[0]!.props.onClick as () => void)();
    await harness.flush();
    expect(fetchedUrls).toEqual(['/api/contracts/contract-1/delete-precheck']);

    await harness.updateProps({ entity: 'contract', id: 'contract-2', onDeleted });
    firstGate.resolve(apiResponse({ code: 0, data: precheckData }));
    await harness.flush();
    expect(singleDeleteModal(harness).open).toBe(false);

    (findByType(harness.tree, Button)[0]!.props.onClick as () => void)();
    await harness.flush();
    expect(fetchedUrls).toEqual([
      '/api/contracts/contract-1/delete-precheck',
      '/api/contracts/contract-2/delete-precheck',
    ]);
    expect(singleDeleteModal(harness).open).toBe(true);

    await confirmDelete(harness);
    expect(deletedUrls).toEqual(['/api/contracts/contract-2']);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    harness.unmount();
  });

  it('onDeleted 返回 Promise/thenable 时订阅拒绝分支，避免未处理 rejection', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return apiResponse({ code: 0, data: precheckData });
      }
      return apiResponse({ code: 0, data: { id: 'contract-1', deletedAt: '2026-12-29T00:00:00.000Z' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    let rejectionHandlerRegistered = false;
    const rejectingThenable = {
      then(_onFulfilled: unknown, onRejected?: (reason: unknown) => unknown) {
        if (typeof onRejected === 'function') rejectionHandlerRegistered = true;
      },
    };
    const rejectingCallback = vi.fn(() => rejectingThenable);
    const { harness, messageMock } = mountDeleteButton({
      onDeleted: rejectingCallback as unknown as () => void,
    });
    await harness.flush();
    await openDeleteModal(harness);
    await confirmDelete(harness);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(rejectingCallback).toHaveBeenCalledTimes(1);
    expect(messageMock.success).toHaveBeenCalledWith('已删除，可在系统 → 回收与归档中恢复');
    expect(rejectionHandlerRegistered).toBe(true);
    harness.unmount();
  });
});

describe('BusinessTrashTab 业务回收站', () => {
  beforeEach(() => {
    sessionMockState.permissions = [
      { resource: 'SYSTEM_DATA', actions: ['READ', 'UPDATE'] },
    ];
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('仅 READ 权限时不渲染恢复入口与行选择；列表展示四类记录、删除人/原因与关联提示且无 antd 告警', async () => {
    sessionMockState.permissions = [{ resource: 'SYSTEM_DATA', actions: ['READ'] }];
    const rows: TrashItemView[] = [
      makeTrashItem({ id: 'c-1', entityType: 'Customer', name: '客户甲', codeLabel: 'KH-001' }),
      makeTrashItem({
        id: 'k-1',
        entityType: 'Contract',
        name: '合同乙',
        codeLabel: 'HT-002',
        parentDeleted: true,
        relationNote: '所属客户也在回收站',
      }),
      makeTrashItem({
        id: 'a-1',
        entityType: 'Attachment',
        name: '附件丙.pdf',
        deletedBy: null,
        reason: null,
      }),
      makeTrashItem({
        id: 'n-1',
        entityType: 'Announcement',
        name: '公告丁',
      }),
    ];
    const fetchMock = vi.fn(async (_input: string | URL | Request) =>
      apiResponse({
        code: 0,
        data: {
          list: rows,
          total: rows.length,
          page: 1,
          pageSize: 20,
          counts: makeCounts({ Customer: 1, Contract: 1, Attachment: 1, Announcement: 1 }),
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { harness } = mountBusinessTrashTab();
    await harness.flush();

    const tableProps = getTrashTableProps(harness);
    expect(tableProps.rowKey).toBe('id');
    expect(tableProps.rowSelection).toBeUndefined();
    expect(tableProps.dataSource).toHaveLength(4);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/admin/trash?');
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('Invoice');
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('Payment');
    expect(
      findByType(harness.tree, Button).some((el) => textOf(el.props.children).includes('恢复')),
    ).toBe(false);

    const cellNodes = rows.map((row, rowIndex) =>
      createElement(
        'div',
        { key: row.id },
        (tableProps.columns ?? []).map((col, colIndex) =>
          createElement(
            'span',
            { key: `${rowIndex}-${colIndex}` },
            col.render ? col.render(null, row, rowIndex) : null,
          ),
        ),
      ),
    );
    expect(findByType(cellNodes, Button)).toHaveLength(0);
    const html = renderStaticWithCleanConsole(createElement('div', null, cellNodes));
    expect(html).toContain('客户甲');
    expect(html).toContain('KH-001');
    expect(html).toContain('合同乙');
    expect(html).toContain('附件丙.pdf');
    expect(html).toContain('公告丁');
    expect(html).toContain('张三');
    expect(html).toContain('E001');
    expect(html).toContain('历史未记录');
    expect(html).toContain('误录入');
    expect(html).toContain('父级已删除');
    expect(html).toContain('所属客户也在回收站');

    renderStaticWithCleanConsole(withoutModalPortals(harness.tree as ReactNode));
    harness.unmount();
  });

  it('手动刷新清空失效选择并让批量恢复按钮按 selectedRows 计数', async () => {
    const initialRows = [
      makeTrashItem({ id: 'sel-1', entityType: 'Customer', name: '客户甲' }),
      makeTrashItem({ id: 'sel-2', entityType: 'Contract', name: '合同乙' }),
    ];
    let loadRound = 0;
    const fetchMock = vi.fn(async () => {
      loadRound += 1;
      const list = loadRound === 1 ? initialRows : [];
      return apiResponse({
        code: 0,
        data: {
          list,
          total: list.length,
          page: 1,
          pageSize: 20,
          counts: makeCounts(list.length > 0 ? { Customer: 1, Contract: 1 } : {}),
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness } = mountBusinessTrashTab();
    try {
      await harness.flush();
      expect(getTrashTableProps(harness).dataSource).toHaveLength(2);

      getTrashTableProps(harness).rowSelection?.onChange?.(['sel-1', 'sel-2']);
      await harness.flush();
      expect(getTrashTableProps(harness).rowSelection?.selectedRowKeys).toEqual(['sel-1', 'sel-2']);

      const findBatchButton = () => {
        const matches = findByType(harness.tree, Button).filter((el) =>
          textOf(el.props.children).includes('批量恢复'),
        );
        expect(matches).toHaveLength(1);
        return matches[0]!.props as unknown as {
          children: ReactNode;
          disabled?: boolean;
          onClick?: () => void;
        };
      };

      const beforeRefresh = findBatchButton();
      expect(textOf(beforeRefresh.children)).toBe('批量恢复 (2)');
      expect(beforeRefresh.disabled).toBe(false);

      const refreshButton = findByType(harness.tree, Button).filter(
        (el) => textOf(el.props.children) === '刷新',
      )[0]!.props as unknown as { onClick?: () => void };
      refreshButton.onClick?.();
      await harness.flush();

      expect(loadRound).toBeGreaterThanOrEqual(2);
      expect(getTrashTableProps(harness).dataSource).toEqual([]);
      expect(getTrashTableProps(harness).rowSelection?.selectedRowKeys).toEqual([]);
      const afterRefresh = findBatchButton();
      expect(textOf(afterRefresh.children)).toBe('批量恢复 (0)');
      expect(afterRefresh.disabled).toBe(true);
    } finally {
      harness.unmount();
    }
  });

  it('筛选、搜索、日期范围与分页正确拼 query，改筛选重置页码并清空选择', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return apiResponse({
        code: 0,
        data: {
          list: [makeTrashItem({ id: 'c-1', entityType: 'Customer', name: '客户甲' })],
          total: 500,
          page: 1,
          pageSize: 20,
          counts: makeCounts({ Customer: 500 }),
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness } = mountBusinessTrashTab();
    await harness.flush();

    getTrashTableProps(harness).rowSelection?.onChange?.(['c-1']);
    getTrashTableProps(harness).pagination?.onChange?.(3, 50);
    await harness.flush();
    let lastUrl = new URL(requestedUrls.at(-1)!, 'http://localhost');
    expect(lastUrl.searchParams.get('page')).toBe('3');
    expect(lastUrl.searchParams.get('pageSize')).toBe('50');

    const selects = findByType(harness.tree, Select);
    expect(selects.length).toBeGreaterThan(0);
    const selectProps = selects[0]!.props as unknown as {
      options: Array<{ value: string; label: string }>;
      onChange: (value: string) => void;
    };
    expect(selectProps.options.map((option) => option.value)).toEqual([
      '',
      'Customer',
      'Contract',
      'Attachment',
      'Announcement',
    ]);
    selectProps.onChange('Contract');
    await harness.flush();
    lastUrl = new URL(requestedUrls.at(-1)!, 'http://localhost');
    expect(lastUrl.searchParams.get('entityType')).toBe('Contract');
    expect(lastUrl.searchParams.get('page')).toBe('1');
    expect(lastUrl.searchParams.get('pageSize')).toBe('50');
    expect(getTrashTableProps(harness).rowSelection?.selectedRowKeys).toEqual([]);

    const searchProps = findByType(harness.tree, Input.Search)[0]!.props as unknown as {
      onSearch: (value: string) => void;
    };
    searchProps.onSearch('  HT 100  ');
    await harness.flush();
    lastUrl = new URL(requestedUrls.at(-1)!, 'http://localhost');
    expect(lastUrl.searchParams.get('keyword')).toBe('HT 100');
    expect(lastUrl.searchParams.get('page')).toBe('1');

    const rangeProps = findByType(harness.tree, DatePicker.RangePicker)[0]!
      .props as unknown as {
      onChange: (dates: [dayjs.Dayjs | null, dayjs.Dayjs | null] | null) => void;
    };
    rangeProps.onChange([dayjs('2026-12-01'), dayjs('2026-12-10')]);
    await harness.flush();
    lastUrl = new URL(requestedUrls.at(-1)!, 'http://localhost');
    expect(lastUrl.searchParams.get('from')).toBe(
      dayjs('2026-12-01').startOf('day').toDate().toISOString(),
    );
    expect(lastUrl.searchParams.get('to')).toBe(
      dayjs('2026-12-10').endOf('day').toDate().toISOString(),
    );
    expect(lastUrl.searchParams.get('page')).toBe('1');
    harness.unmount();
  });

  it('快速切换类型时慢旧响应不能覆盖新筛选结果', async () => {
    const pendingGets: Array<{
      url: string;
      deferred: ReturnType<typeof deferred<Response>>;
    }> = [];
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const d = deferred<Response>();
      pendingGets.push({ url: String(input), deferred: d });
      return d.promise;
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness } = mountBusinessTrashTab();
    await harness.flush();
    expect(pendingGets).toHaveLength(1);

    const selectProps = findByType(harness.tree, Select)[0]!.props as unknown as {
      onChange: (value: string) => void;
    };
    selectProps.onChange('Contract');
    await harness.flush();
    expect(pendingGets).toHaveLength(2);
    expect(pendingGets[1]!.url).toContain('entityType=Contract');

    const newRow = makeTrashItem({ id: 'new-k', entityType: 'Contract', name: '新筛选合同' });
    pendingGets[1]!.deferred.resolve(
      apiResponse({
        code: 0,
        data: {
          list: [newRow],
          total: 1,
          page: 1,
          pageSize: 20,
          counts: makeCounts({ Contract: 1 }),
        },
      }),
    );
    await harness.flush();
    expect(getTrashTableProps(harness).dataSource?.map((row) => row.id)).toEqual(['new-k']);

    const staleRow = makeTrashItem({ id: 'old-c', entityType: 'Customer', name: '旧筛选客户' });
    pendingGets[0]!.deferred.resolve(
      apiResponse({
        code: 0,
        data: {
          list: [staleRow],
          total: 1,
          page: 1,
          pageSize: 20,
          counts: makeCounts({ Customer: 1 }),
        },
      }),
    );
    await harness.flush();
    expect(getTrashTableProps(harness).dataSource?.map((row) => row.id)).toEqual(['new-k']);
    expect(getTrashTableProps(harness).loading).toBe(false);
    harness.unmount();
  });

  it('恢复流程：预检默认值、父级勾选校验、精确恢复载荷、部分失败结果弹窗及慢 reload 防覆盖', async () => {
    const initialRows: TrashItemView[] = [
      makeTrashItem({ id: 'k-1', entityType: 'Contract', name: '合同一' }),
      makeTrashItem({ id: 'c-1', entityType: 'Customer', name: '客户甲' }),
      makeTrashItem({ id: 'a-1', entityType: 'Attachment', name: '附件一' }),
      makeTrashItem({ id: 'n-1', entityType: 'Announcement', name: '公告一' }),
    ];
    const preflightResults: TrashPreflightView[] = [
      {
        entityType: 'Contract',
        id: 'k-1',
        label: '合同一（HT-1）',
        canRestore: true,
        conflicts: [
          { field: 'contractNo', label: '合同编号', currentValue: 'HT-1', suggestedValue: 'HT-1-R' },
        ],
        parent: { entityType: 'Customer', id: 'c-1', label: '客户甲', isDeleted: true },
        requiresParentRestore: true,
      },
      {
        entityType: 'Customer',
        id: 'c-1',
        label: '客户甲',
        canRestore: true,
        conflicts: [
          {
            field: 'unifiedSocialCreditCode',
            label: '统一社会信用代码',
            currentValue: '91330100AAA',
            suggestedValue: '',
          },
        ],
      },
      {
        entityType: 'Attachment',
        id: 'a-1',
        label: '附件一',
        canRestore: true,
        conflicts: [],
        parent: { entityType: 'Contract', id: 'k-parent', label: 'HT-P', isDeleted: true },
      },
      {
        entityType: 'Announcement',
        id: 'n-1',
        label: '公告一',
        canRestore: false,
        error: '记录未处于回收站状态',
        conflicts: [],
      },
    ];

    const slowReload = deferred<Response>();
    const filterRow = makeTrashItem({ id: 'filter-only', entityType: 'Customer', name: '筛选后客户' });
    let listCalls = 0;
    const restoreBodies: unknown[] = [];
    const preflightBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.startsWith('/api/admin/trash?') && method === 'GET') {
        listCalls += 1;
        if (listCalls === 1) {
          return apiResponse({
            code: 0,
            data: {
              list: initialRows,
              total: 4,
              page: 1,
              pageSize: 20,
              counts: makeCounts({ Contract: 1, Customer: 1, Attachment: 1, Announcement: 1 }),
            },
          });
        }
        if (listCalls === 2) return slowReload.promise;
        return apiResponse({
          code: 0,
          data: {
            list: [filterRow],
            total: 1,
            page: 1,
            pageSize: 20,
            counts: makeCounts({ Customer: 1 }),
          },
        });
      }
      if (url === '/api/admin/trash/preflight' && method === 'POST') {
        preflightBodies.push(JSON.parse(String(init?.body)));
        return apiResponse({ code: 0, data: { results: preflightResults } });
      }
      if (url === '/api/admin/trash/restore' && method === 'POST') {
        restoreBodies.push(JSON.parse(String(init?.body)));
        return apiResponse({
          code: 0,
          data: {
            succeeded: [
              { entityType: 'Contract', id: 'k-1', name: '合同一' },
              { entityType: 'Customer', id: 'c-1', name: '客户甲' },
            ],
            failed: [{ entityType: 'Attachment', id: 'a-1', name: '附件一', reason: '模拟附件占用' }],
            succeededCount: 2,
            failedCount: 1,
          },
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness, messageMock } = mountBusinessTrashTab();
    await harness.flush();

    expect(getButtonContaining(harness.tree, '批量恢复').disabled).toBe(true);
    getTrashTableProps(harness).rowSelection?.onChange?.(['k-1', 'c-1', 'a-1', 'n-1']);
    await harness.flush();
    expect(getButtonContaining(harness.tree, '批量恢复').disabled).toBe(false);

    getButtonContaining(harness.tree, '批量恢复').onClick?.();
    await harness.flush();

    expect(preflightBodies).toEqual([
      {
        items: [
          { entityType: 'Contract', id: 'k-1' },
          { entityType: 'Customer', id: 'c-1' },
          { entityType: 'Attachment', id: 'a-1' },
          { entityType: 'Announcement', id: 'n-1' },
        ],
      },
    ]);
    let restoreModal = getModalByTitle(harness, '恢复确认');
    expect(restoreModal.open).toBe(true);
    expect(restoreModal.okButtonProps?.disabled).toBe(false);
    expect(renderStaticWithCleanConsole(restoreModal.children)).toContain('仍在回收站');

    const expandedRestoreBody = expandStatelessComponents(restoreModal.children);
    const conflictInputs = findByType(expandedRestoreBody, Input).map(
      (el) => el.props as unknown as { value: string; onChange: (e: { target: { value: string } }) => void },
    );
    expect(conflictInputs.map((input) => input.value)).toEqual(['HT-1-R', '']);
    expect(renderStaticWithCleanConsole(restoreModal.children)).toContain('记录未处于回收站状态');

    const parentCheckbox = findByType(expandedRestoreBody, Checkbox)[0]!;
    expect((parentCheckbox.props as unknown as { checked: boolean }).checked).toBe(true);
    (parentCheckbox.props as unknown as { onChange: (e: { target: { checked: boolean } }) => void }).onChange({
      target: { checked: false },
    });
    await harness.flush();
    restoreModal = getModalByTitle(harness, '恢复确认');
    expect(restoreModal.okButtonProps?.disabled).toBe(true);

    conflictInputs[0]!.onChange({ target: { value: '  HT-2  ' } });
    await harness.flush();
    expect(getModalByTitle(harness, '恢复确认').okButtonProps?.disabled).toBe(true);

    const recheckBox = findByType(
      expandStatelessComponents(getModalByTitle(harness, '恢复确认').children),
      Checkbox,
    )[0]!;
    (recheckBox.props as unknown as { onChange: (e: { target: { checked: boolean } }) => void }).onChange({
      target: { checked: true },
    });
    await harness.flush();
    expect(getModalByTitle(harness, '恢复确认').okButtonProps?.disabled).toBe(false);

    (getModalByTitle(harness, '恢复确认').onOk as (() => void) | undefined)?.();
    await harness.flush();

    expect(restoreBodies).toEqual([
      {
        items: [
          {
            entityType: 'Contract',
            id: 'k-1',
            overrides: { contractNo: 'HT-2' },
            restoreWithParent: true,
          },
          {
            entityType: 'Customer',
            id: 'c-1',
            overrides: { unifiedSocialCreditCode: '' },
          },
          { entityType: 'Attachment', id: 'a-1' },
        ],
      },
    ]);
    expect(getModalByTitle(harness, '恢复确认').open).toBe(false);
    const resultModal = getModalByTitle(harness, '恢复结果');
    expect(resultModal.open).toBe(true);
    expect(resultModal.footer).toBeNull();
    const resultHtml = renderStaticWithCleanConsole(resultModal.children);
    expect(resultHtml).toContain('成功 2 条');
    expect(resultHtml).toContain('失败 1 条');
    expect(resultHtml).toContain('附件一');
    expect(resultHtml).toContain('模拟附件占用');
    expect(getTrashTableProps(harness).rowSelection?.selectedRowKeys).toEqual([]);
    expect(listCalls).toBe(2);

    // 恢复后的慢 reload 尚未返回时，用户改了类型筛选：新筛选结果不能被慢 reload 覆盖
    (findByType(harness.tree, Select)[0]!.props as unknown as { onChange: (v: string) => void }).onChange(
      'Customer',
    );
    await harness.flush();
    expect(listCalls).toBe(3);
    expect(getTrashTableProps(harness).dataSource?.map((row) => row.id)).toEqual(['filter-only']);

    slowReload.resolve(
      apiResponse({
        code: 0,
        data: {
          list: initialRows,
          total: 4,
          page: 1,
          pageSize: 20,
          counts: makeCounts({ Contract: 1, Customer: 1, Attachment: 1, Announcement: 1 }),
        },
      }),
    );
    await harness.flush();
    expect(getTrashTableProps(harness).dataSource?.map((row) => row.id)).toEqual(['filter-only']);
    expect(getTrashTableProps(harness).loading).toBe(false);
    expect(messageMock.error).not.toHaveBeenCalled();
    renderStaticWithCleanConsole(withoutModalPortals(harness.tree as ReactNode));
    harness.unmount();
  });

  it('预检接口失败不打开恢复弹窗；全部不可恢复时展示原因并禁用确认', async () => {
    let preflightMode: 'error' | 'all-blocked' = 'error';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/admin/trash/preflight' && init?.method === 'POST') {
        if (preflightMode === 'error') {
          return apiResponse({ code: 403, message: '无恢复预检权限' }, false, 403);
        }
        return apiResponse({
          code: 0,
          data: {
            results: [
              {
                entityType: 'Announcement',
                id: 'n-1',
                label: '公告一',
                canRestore: false,
                error: '记录未处于回收站状态',
                conflicts: [],
              },
            ],
          },
        });
      }
      return apiResponse({
        code: 0,
        data: {
          list: [makeTrashItem({ id: 'n-1', entityType: 'Announcement', name: '公告一' })],
          total: 1,
          page: 1,
          pageSize: 20,
          counts: makeCounts({ Announcement: 1 }),
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { harness, messageMock } = mountBusinessTrashTab();
    await harness.flush();

    getRowRestoreButton(harness).onClick?.();
    await harness.flush();
    expect(getModalByTitle(harness, '恢复确认').open).toBe(false);
    expect(messageMock.error).toHaveBeenCalledWith('无恢复预检权限');

    preflightMode = 'all-blocked';
    getRowRestoreButton(harness).onClick?.();
    await harness.flush();
    const blockedModal = getModalByTitle(harness, '恢复确认');
    expect(blockedModal.open).toBe(true);
    expect(blockedModal.okButtonProps?.disabled).toBe(true);
    const alerts = findByType(blockedModal.children, Alert);
    expect(alerts.length).toBeGreaterThan(0);
    expect((alerts[0]!.props as Record<string, unknown>).message).toBeUndefined();
    expect(renderStaticWithCleanConsole(blockedModal.children)).toContain('记录未处于回收站状态');

    const callsBeforeConfirm = fetchMock.mock.calls.length;
    (blockedModal.onOk as (() => void) | undefined)?.();
    await harness.flush();
    expect(fetchMock.mock.calls.length).toBe(callsBeforeConfirm);
    harness.unmount();
  });
});
