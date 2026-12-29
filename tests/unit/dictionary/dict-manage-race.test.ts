import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Menu, Switch, Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { HookHarness, findButtonByText, findByType, findElements } from "@/tests/helpers/hook-harness";
import { DictManageTab } from "@/app/(app)/admin/dictionaries/_components/DictManageTab";
import type { DictManageRow } from "@/app/(app)/admin/dictionaries/_components/dict-manage-helpers";
import { DICT_CATEGORY_SPECS } from "@/lib/dictionary/registry";

const mocks = vi.hoisted(() => ({
  refreshDict: vi.fn(),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: {
      user: {
        id: "u-admin",
        permissions: [
          { resource: "SYSTEM_CONFIG", actions: ["READ", "CREATE", "UPDATE", "EXPORT"] },
          { resource: "OPERATION_LOG", actions: ["READ"] },
        ],
      },
    },
  }),
}));

vi.mock("@/lib/client/use-breakpoint", () => ({
  useResponsive: () => ({ isMobile: false, bp: null, md: true, sm: true, lg: true, isPhone: false }),
}));

vi.mock("@/lib/client/dict-client", () => ({
  refreshDict: mocks.refreshDict,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}

function makeRow(
  category: string,
  id: string,
  code: string,
  label: string,
  sort = 0,
  isActive = false,
): DictManageRow {
  return {
    id,
    category,
    code,
    label,
    sort,
    isActive,
    parentCode: null,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T01:00:00.000Z",
    usageCount: category === "CUSTOMER_INDUSTRY" ? 0 : null,
  };
}

function serverOrder(rows: readonly DictManageRow[], items?: Array<{ id: string; sort: number }>): DictManageRow[] {
  const sortMap = new Map((items ?? []).map((it) => [it.id, it.sort]));
  return rows
    .map((r) => ({ ...r, sort: sortMap.get(r.id) ?? r.sort }))
    .sort((a, b) => a.sort - b.sort || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

describe("DictManageTab 慢写完成后刷新当前视图与重复 sort 重排（HookHarness 驱动真实组件）", () => {
  const messageMock = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
  const modalConfirmMock = vi.fn();

  let listGetUrls: string[];
  let summaryGetCount: number;
  let patchBodies: Array<{ isActive?: boolean }>;
  let reorderBodies: Array<{ items: Array<{ id: string; sort: number }> }>;
  let patchImpl: ((body: { isActive?: boolean }) => Promise<unknown>) | null;
  let reorderImpl: ((body: { items: Array<{ id: string; sort: number }> }) => Promise<void>) | null;
  let dbRowsByCategory: Record<string, DictManageRow[]>;
  let totalByKey: Record<string, number>;

  function summaryData() {
    return Object.values(DICT_CATEGORY_SPECS).map((s) => ({
      category: s.category,
      label: s.label,
      group: s.group,
      readonly: s.readonly,
      deprecated: Boolean(s.deprecated),
      total: dbRowsByCategory[s.category]?.length ?? 1,
      activeCount: 1,
    }));
  }

  const fetchMock = vi.fn(async (urlInput: unknown, init?: RequestInit): Promise<Response> => {
    const raw = String(urlInput);
    const u = new URL(raw, "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();

    if (method === "GET" && u.pathname === "/api/dictionaries") {
      if (u.searchParams.get("view") === "summary") {
        summaryGetCount += 1;
        return jsonResponse({ code: 0, data: summaryData() });
      }
      listGetUrls.push(raw);
      if (u.searchParams.get("tree") === "true") {
        return jsonResponse({
          code: 0,
          data: [
            {
              id: "tree-p",
              code: "R11",
              label: "浙江省",
              parentCode: null,
              isActive: true,
              children: [
                {
                  id: "tree-c",
                  code: "R11.01",
                  label: "杭州市",
                  parentCode: "R11",
                  isActive: true,
                  children: [],
                },
              ],
            },
          ],
        });
      }
      const category = u.searchParams.get("category") ?? "";
      const page = Number(u.searchParams.get("page") ?? "1");
      const keyword = u.searchParams.get("keyword") ?? "";
      const key = `${category}|${page}|${keyword}`;
      const all = dbRowsByCategory[category] ?? [];
      let list: DictManageRow[];
      if (keyword) {
        list = all.filter((r) => r.label.includes(keyword) || r.code.includes(keyword));
      } else {
        list = page === 1 ? all.filter((_, i) => i < 50) : all.filter((_, i) => i >= 50);
      }
      return jsonResponse({
        code: 0,
        data: {
          list: structuredClone(list),
          total: totalByKey[key] ?? list.length,
          page,
          pageSize: Number(u.searchParams.get("pageSize") ?? "50"),
        },
      });
    }

    if (method === "PATCH" && u.pathname.startsWith("/api/dictionaries/")) {
      const body = JSON.parse(String(init?.body)) as { isActive?: boolean };
      patchBodies.push(body);
      const data = patchImpl ? await patchImpl(body) : { ok: true, ...body };
      return jsonResponse({ code: 0, data });
    }

    if (method === "POST" && u.pathname === "/api/dictionaries/reorder") {
      const body = JSON.parse(String(init?.body)) as { items: Array<{ id: string; sort: number }> };
      reorderBodies.push(body);
      if (reorderImpl) await reorderImpl(body);
      return jsonResponse({ code: 0, data: { ok: true, count: body.items.length } });
    }

    if (method === "POST" && u.pathname === "/api/dictionaries/batch-status") {
      return jsonResponse({ code: 0, data: { updated: 1 } });
    }

    throw new Error(`未预期的请求: ${method} ${raw}`);
  });

  function mountTab() {
    const contexts = new Map<unknown, unknown>([
      ["app-context", { message: messageMock, modal: { confirm: modalConfirmMock }, notification: {} }],
    ]);
    return new HookHarness<Record<string, never>>(() => DictManageTab(), {}, { contexts });
  }

  function mainTable(harness: HookHarness<Record<string, never>>) {
    const tables = findByType(harness.tree, Table);
    expect(tables).toHaveLength(1);
    return tables[0]!.props as {
      dataSource: DictManageRow[];
      columns: ColumnsType<DictManageRow>;
      pagination: { current?: number; pageSize?: number; onChange?: (p: number, ps: number) => void };
    };
  }

  function rowActionButton(
    harness: HookHarness<Record<string, never>>,
    rowId: string,
    label: string,
  ) {
    const table = mainTable(harness);
    const rows = table.dataSource;
    const rowIndex = rows.findIndex((r) => r.id === rowId);
    expect(rowIndex).toBeGreaterThanOrEqual(0);
    const row = rows[rowIndex]!;
    const col = table.columns.find((c) => (c as { key?: string }).key === "actions");
    expect(col).toBeDefined();
    const cell = (col!.render as (v: unknown, r: DictManageRow, i: number) => unknown)(undefined, row, rowIndex);
    const buttons = findButtonByText(cell, label);
    expect(buttons).toHaveLength(1);
    return buttons[0]!.props as {
      disabled?: boolean;
      loading?: boolean;
      onClick: () => void;
    };
  }

  function switchCategory(harness: HookHarness<Record<string, never>>, category: string) {
    const menus = findByType(harness.tree, Menu);
    expect(menus).toHaveLength(1);
    const onClick = menus[0]!.props.onClick as ((info: { key: string }) => void) | undefined;
    expect(onClick).toBeTypeOf("function");
    onClick!({ key: category });
  }

  function categoryOfListUrl(raw: string): string | null {
    const u = new URL(raw, "http://localhost");
    if (u.searchParams.get("view") === "summary") return null;
    return u.searchParams.get("category");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    listGetUrls = [];
    summaryGetCount = 0;
    patchBodies = [];
    reorderBodies = [];
    patchImpl = null;
    reorderImpl = null;
    dbRowsByCategory = {
      CUSTOMER_INDUSTRY: [
        makeRow("CUSTOMER_INDUSTRY", "a-1", "A", "行业甲", 0, false),
        ...Array.from({ length: 49 }, (_, i) =>
          makeRow("CUSTOMER_INDUSTRY", `a-fill-${i}`, `F${String(i).padStart(3, "0")}`, `填充${i}`, i + 1, true),
        ),
        makeRow("CUSTOMER_INDUSTRY", "a-p2", "P2", "第2页化工专属项", 51, true),
      ],
      CUSTOMER_SOURCE: [makeRow("CUSTOMER_SOURCE", "b-1", "SRC1", "来源B1", 0, true)],
    };
    totalByKey = {
      "CUSTOMER_INDUSTRY|1|": 51,
      "CUSTOMER_INDUSTRY|2|": 51,
    };
    mocks.refreshDict.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("慢 PATCH + 慢 refreshDict 完成前切到类目 B（B 已加载），完成后只请求/写入 B，绝不补发 A 的列表请求", async () => {
    const patchGate = deferred<{ id: string; isActive: boolean }>();
    const refreshGate = deferred<undefined>();
    patchImpl = () => patchGate.promise;
    mocks.refreshDict.mockReturnValue(refreshGate.promise);

    const harness = mountTab();
    await harness.flush();

    // 初始类目 A 已加载
    expect(mainTable(harness).dataSource).toHaveLength(50);
    expect(mainTable(harness).dataSource[0]?.id).toBe("a-1");
    const initialAGetCount = listGetUrls.filter((u) => categoryOfListUrl(u) === "CUSTOMER_INDUSTRY").length;
    expect(initialAGetCount).toBe(1);

    // 对 A 的 a-1 发起启用（isActive: false -> true 直接执行，不走 modal.confirm）
    rowActionButton(harness, "a-1", "启用").onClick();
    await harness.flush();
    expect(patchBodies).toEqual([{ isActive: true }]);

    // PATCH 未完成时切换到类目 B = CUSTOMER_SOURCE，并等 B 加载完成
    switchCategory(harness, "CUSTOMER_SOURCE");
    await harness.flush();
    expect(mainTable(harness).dataSource.map((r) => r.id)).toEqual(["b-1"]);

    const bStartIndex = listGetUrls.findIndex((u) => categoryOfListUrl(u) === "CUSTOMER_SOURCE");
    expect(bStartIndex).toBeGreaterThanOrEqual(0);

    // 慢 PATCH resolve，随后进入慢 refreshDict 阶段
    patchGate.resolve({ id: "a-1", isActive: true });
    await harness.flush();

    // refreshDict 应针对当前最新类目 B，而非旧闭包里的 A
    expect(mocks.refreshDict).toHaveBeenCalledTimes(1);
    expect(mocks.refreshDict).toHaveBeenLastCalledWith("CUSTOMER_SOURCE");
    // refreshDict 尚未完成时，不应发出任何针对 A 的列表请求
    expect(listGetUrls.slice(bStartIndex).every((u) => categoryOfListUrl(u) === "CUSTOMER_SOURCE")).toBe(true);

    // 慢 refreshDict 也完成，afterMutate 继续触发 loadRows + loadSummary
    refreshGate.resolve(undefined);
    await harness.flush();
    expect(summaryGetCount).toBeGreaterThanOrEqual(2);

    // 从切到 B 之后发生的所有列表请求全部是 B，绝不出现旧 A 分页请求
    const afterSwitchGets = listGetUrls.slice(bStartIndex);
    expect(afterSwitchGets.length).toBeGreaterThanOrEqual(2); // B 初始加载 + afterMutate 对当前视图的刷新
    expect(afterSwitchGets.every((u) => categoryOfListUrl(u) === "CUSTOMER_SOURCE")).toBe(true);
    expect(categoryOfListUrl(listGetUrls.at(-1)!)).toBe("CUSTOMER_SOURCE");

    // 表格最终保持 B 的数据，菜单选中项仍为 B
    expect(mainTable(harness).dataSource.map((r) => r.category)).toEqual(["CUSTOMER_SOURCE"]);
    expect(mainTable(harness).dataSource.map((r) => r.id)).toEqual(["b-1"]);
    expect(findByType(harness.tree, Menu)[0]!.props.selectedKeys).toEqual(["CUSTOMER_SOURCE"]);
    expect(messageMock.success).toHaveBeenCalledWith("已启用");
    expect(messageMock.error).not.toHaveBeenCalled();

    harness.unmount();
  });

  it("慢 PATCH 在途期间翻页并搜索新关键词，resolve 后只刷新最新分页/筛选视图，不回写旧页数据", async () => {
    const patchGate = deferred<{ id: string; isActive: boolean }>();
    patchImpl = () => patchGate.promise;

    const harness = mountTab();
    await harness.flush();

    rowActionButton(harness, "a-1", "启用").onClick();
    await harness.flush();
    expect(patchBodies).toHaveLength(1);

    // 翻到第 2 页
    mainTable(harness).pagination.onChange!(2, 50);
    await harness.flush();
    expect(mainTable(harness).pagination.current).toBe(2);
    expect(mainTable(harness).dataSource.map((r) => r.id)).toEqual(["a-p2"]);

    // 再输入关键词“化工”搜索（onSearch 重置回第 1 页并带 keyword）
    const searches = findElements(
      harness.tree,
      (el) => (el.props as { placeholder?: string }).placeholder === "搜索名称或编码",
    );
    expect(searches.length).toBeGreaterThanOrEqual(1);
    const onSearch = (searches[0]!.props as { onSearch: (v: string) => void }).onSearch;
    onSearch("化工");
    await harness.flush();
    expect(mainTable(harness).dataSource.map((r) => r.id)).toEqual(["a-p2"]);

    const idxAfterSearch = listGetUrls.length;
    patchGate.resolve({ id: "a-1", isActive: true });
    await harness.flush();

    const afterSearchGets = listGetUrls.slice(idxAfterSearch);
    // afterMutate 刷新当前最新视图（category=CUSTOMER_INDUSTRY&keyword=化工&page=1）
    expect(afterSearchGets.length).toBe(1);
    for (const raw of afterSearchGets) {
      const u = new URL(raw, "http://localhost");
      expect(u.searchParams.get("category")).toBe("CUSTOMER_INDUSTRY");
      expect(u.searchParams.get("keyword")).toBe("化工");
      expect(u.searchParams.get("page")).toBe("1");
    }
    expect(mainTable(harness).dataSource.map((r) => r.id)).toEqual(["a-p2"]);
    expect(mainTable(harness).pagination.current).toBe(1);
    expect(messageMock.error).not.toHaveBeenCalled();

    harness.unmount();
  });

  it("慢写请求在途切到 REGION 树类目后完成：后续只走 REGION tree 请求并展示拍平树数据", async () => {
    const patchGate = deferred<{ id: string; isActive: boolean }>();
    patchImpl = () => patchGate.promise;

    const harness = mountTab();
    await harness.flush();

    rowActionButton(harness, "a-1", "启用").onClick();
    await harness.flush();
    expect(patchBodies).toHaveLength(1);

    switchCategory(harness, "REGION");
    await harness.flush();
    expect(mainTable(harness).dataSource.map((r) => r.code)).toEqual(["R11", "R11.01"]);

    const idxAfterRegionLoaded = listGetUrls.length;
    patchGate.resolve({ id: "a-1", isActive: true });
    await harness.flush();

    const laterGets = listGetUrls.slice(idxAfterRegionLoaded);
    expect(laterGets.length).toBe(1);
    expect(new URL(laterGets[0]!, "http://localhost").searchParams.get("category")).toBe("REGION");
    expect(new URL(laterGets[0]!, "http://localhost").searchParams.get("tree")).toBe("true");
    expect(mainTable(harness).dataSource.map((r) => r.code)).toEqual(["R11", "R11.01"]);
    expect(mainTable(harness).dataSource.every((r) => r.createdAt === "")).toBe(true);
    expect(messageMock.error).not.toHaveBeenCalled();

    harness.unmount();
  });

  it("全部 sort=0 时点击下移提交破平重排并刷新；首行上移/末行下移边界 plan 为 null 时不发请求不弹成功提示", async () => {
    dbRowsByCategory.CUSTOMER_INDUSTRY = [
      makeRow("CUSTOMER_INDUSTRY", "a", "A", "甲", 0, true),
      makeRow("CUSTOMER_INDUSTRY", "b", "B", "乙", 0, true),
      makeRow("CUSTOMER_INDUSTRY", "c", "C", "丙", 0, true),
    ];

    const harness = mountTab();
    await harness.flush();
    expect(mainTable(harness).dataSource.map((r) => r.code)).toEqual(["A", "B", "C"]);

    // 打开“调整排序” Switch（排除“显示已停用” Switch：后者初始 checked=true）
    const switches = findByType(harness.tree, Switch);
    const sortSwitch = switches.find((el) => el.props.checked === false && el.props.disabled !== true);
    expect(sortSwitch).toBeDefined();
    (sortSwitch!.props.onChange as (checked: boolean) => void)(true);
    await harness.flush();

    // 首项上移与末项下移按钮本身 disabled，且即使触发 onClick 也不发请求、不弹“排序已更新”
    const firstUp = rowActionButton(harness, "a", "上移");
    expect(firstUp.disabled).toBe(true);
    firstUp.onClick();
    const lastDown = rowActionButton(harness, "c", "下移");
    expect(lastDown.disabled).toBe(true);
    lastDown.onClick();
    await harness.flush();
    expect(reorderBodies).toEqual([]);
    expect(messageMock.success).not.toHaveBeenCalledWith("排序已更新");

    // 首行下移：服务端重排后顺序应为 [b, a, c]（即 B, A, C），不能被 code asc 拉回 [A, B, C]
    const firstDown = rowActionButton(harness, "a", "下移");
    expect(firstDown.disabled).toBeFalsy();
    firstDown.onClick();
    await harness.flush();

    expect(reorderBodies).toHaveLength(1);
    const persisted = serverOrder(dbRowsByCategory.CUSTOMER_INDUSTRY!, reorderBodies[0]!.items);
    expect(persisted.map((r) => r.id)).toEqual(["b", "a", "c"]);
    expect(messageMock.success).toHaveBeenCalledWith("排序已更新");
    // afterMutate 刷新了当前类目列表
    expect(categoryOfListUrl(listGetUrls.at(-1)!)).toBe("CUSTOMER_INDUSTRY");
    expect(messageMock.error).not.toHaveBeenCalled();

    harness.unmount();
  });
});
