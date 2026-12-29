"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import {
  App as AntdApp,
  Alert,
  Button,
  Drawer,
  Input,
  Menu,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  type MenuProps,
} from "antd";
import {
  DownloadOutlined,
  HistoryOutlined,
  PlusOutlined,
  ReloadOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { getDictSpec } from "@/lib/dictionary/registry";
import { formatDateTime } from "@/lib/shared/format";
import { downloadExcel } from "@/lib/client/excel-client";
import { refreshDict } from "@/lib/client/dict-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { shortActionLabel, shortActionTone } from "@/lib/operation-log/format";
import { OperationLogDrawer } from "@/components/operation-log/operation-log-drawer";
import type { OperationLogRow } from "@/server/services/admin/operation-log";
import type { DictUsageItem } from "@/server/services/admin/dictionary";
import type { DictRow } from "./DictTableView";
import { DictEditDrawer } from "./DictEditDrawer";
import { CreateDictDrawer } from "./CreateDictDrawer";
import { DictImportModal } from "./DictImportModal";
import {
  buildCategoryMenuGroups,
  buildDictListUrl,
  canDictAction,
  canViewOperationLog,
  DEFAULT_DICT_CATEGORY,
  flattenRegionTree,
  planMoveRow,
  REGION_TREE_URL,
  resolveSelectedCategory,
  type CategorySummary,
  type DictManageRow,
} from "./dict-manage-helpers";

async function requestData<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  const j = (await res.json().catch(() => null)) as {
    code?: number;
    message?: string;
    data?: unknown;
  } | null;
  if (!res.ok || !j || j.code !== 0) {
    throw new Error(j?.message || `请求失败 (${res.status})`);
  }
  return j.data as T;
}

function sendJson<T>(url: string, method: "POST" | "PATCH", body: unknown): Promise<T> {
  return requestData<T>(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** 消费 AntdApp modal.confirm 实例：置 silent 避免 onOk reject 派生未处理 Promise */
function consumeConfirm(instance: unknown): void {
  void Promise.resolve(instance).then(
    () => undefined,
    () => undefined,
  );
}

type DictListViewQuery = {
  selected: string;
  page: number;
  pageSize: number;
  includeInactive: boolean;
  keyword: string;
  isTree: boolean;
};

function viewQueryKey(v: DictListViewQuery): string {
  return JSON.stringify([
    v.selected,
    v.page,
    v.pageSize,
    v.includeInactive,
    v.keyword,
    v.isTree,
  ]);
}

export function DictManageTab() {
  const { message, modal } = AntdApp.useApp();
  const { isMobile } = useResponsive();
  const { data: session } = useSession();
  const perms = useMemo(() => session?.user.permissions ?? [], [session]);

  const canCreate = canDictAction(perms, "CREATE");
  const canUpdate = canDictAction(perms, "UPDATE");
  const canExport = canDictAction(perms, "EXPORT");
  const canReadLogs = canViewOperationLog(perms);

  const [summaries, setSummaries] = useState<CategorySummary[]>([]);
  const [selected, setSelected] = useState<string>(DEFAULT_DICT_CATEGORY);
  const [rows, setRows] = useState<DictManageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const [keyword, setKeyword] = useState("");
  const [appliedKeyword, setAppliedKeyword] = useState("");
  const [includeInactive, setIncludeInactive] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [sortMode, setSortMode] = useState(false);

  const [editTarget, setEditTarget] = useState<DictRow | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [changeLogOpen, setChangeLogOpen] = useState(false);
  const [usagesRow, setUsagesRow] = useState<DictManageRow | null>(null);

  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [exporting, setExporting] = useState(false);

  const rowsSeqRef = useRef(0);
  const summarySeqRef = useRef(0);

  const spec = getDictSpec(selected);
  const isTree = spec?.shape === "tree";
  const viewQuery: DictListViewQuery = useMemo(
    () => ({ selected, page, pageSize, includeInactive, keyword: appliedKeyword, isTree }),
    [selected, page, pageSize, includeInactive, appliedKeyword, isTree],
  );
  const viewRef = useRef<DictListViewQuery>(viewQuery);
  viewRef.current = viewQuery;

  const isEditableCategory = Boolean(spec && spec.group === "editable" && !spec.readonly);
  const categoryLabel = spec?.label ?? selected;

  const loadSummary = useCallback(async () => {
    const seq = ++summarySeqRef.current;
    try {
      const list = await requestData<CategorySummary[]>("/api/dictionaries?view=summary");
      if (seq !== summarySeqRef.current) return;
      setSummaries(list ?? []);
    } catch (e) {
      if (seq !== summarySeqRef.current) return;
      message.error((e as Error).message || "加载字典类目汇总失败");
    }
  }, [message]);

  // 稳定 loader：从 viewRef 读取调用时的最新视图参数；响应返回时同时校验请求序号与最新视图 key
  const loadRows = useCallback(async () => {
    const view = viewRef.current;
    const key = viewQueryKey(view);
    const seq = ++rowsSeqRef.current;
    const isCurrent = () => seq === rowsSeqRef.current && viewQueryKey(viewRef.current) === key;
    setLoading(true);
    try {
      if (view.isTree) {
        // REGION 树固定 URL（不能拼 page/includeInactive/keyword，否则路由退化为普通分页分支）
        const nodes = await requestData<Parameters<typeof flattenRegionTree>[0]>(REGION_TREE_URL);
        if (!isCurrent()) return;
        const flat = flattenRegionTree(nodes);
        setRows(flat);
        setTotal(flat.length);
      } else {
        const url = buildDictListUrl({
          category: view.selected,
          includeInactive: view.includeInactive,
          keyword: view.keyword,
          page: view.page,
          pageSize: view.pageSize,
        });
        const data = await requestData<{
          list: DictManageRow[];
          total: number;
          page: number;
          pageSize: number;
        }>(url);
        if (!isCurrent()) return;
        setRows(data.list ?? []);
        setTotal(data.total ?? 0);
      }
    } catch (e) {
      if (!isCurrent()) return;
      setRows([]);
      setTotal(0);
      message.error((e as Error).message || "加载字典失败");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    void loadSummary();
    return () => {
      summarySeqRef.current += 1;
    };
  }, [loadSummary]);

  useEffect(() => {
    viewRef.current = viewQuery;
    void loadRows();
    return () => {
      rowsSeqRef.current += 1;
    };
  }, [viewQuery, loadRows]);

  const handleSelectCategory = useCallback((next: string) => {
    setSelected(next);
    setPage(1);
    setKeyword("");
    setAppliedKeyword("");
    setSelectedRowKeys([]);
    setSortMode(false);
    setRows([]);
    setTotal(0);
  }, []);

  // summary 返回后兜底非法 selected 到第一个可维护类目
  useEffect(() => {
    if (summaries.length === 0) return;
    const fallback = resolveSelectedCategory(selected, summaries);
    if (fallback !== selected) handleSelectCategory(fallback);
  }, [summaries, selected, handleSelectCategory]);

  // 稳定 afterMutate：写请求与 refreshDict 完成后均从最新视图触发刷新，绝不复用过期闭包的 selected/loadRows
  const afterMutate = useCallback(async () => {
    await refreshDict(viewRef.current.selected).catch(() => undefined);
    await Promise.all([loadRows(), loadSummary()]);
  }, [loadRows, loadSummary]);

  const handleMutated = useCallback(() => {
    void afterMutate();
  }, [afterMutate]);

  async function performToggle(row: DictManageRow, next: boolean): Promise<boolean> {
    if (rowBusyId) return false;
    setRowBusyId(row.id);
    try {
      await sendJson(`/api/dictionaries/${encodeURIComponent(row.id)}`, "PATCH", { isActive: next });
      message.success(next ? "已启用" : "已停用");
      await afterMutate();
      return true;
    } catch (e) {
      message.error((e as Error).message || "操作失败");
      return false;
    } finally {
      setRowBusyId(null);
    }
  }

  function handleToggleActive(row: DictManageRow, next: boolean) {
    if (next === false && (row.usageCount ?? 0) > 0) {
      const instance = modal.confirm({
        title: `确认停用「${row.label}」？`,
        content: `当前有 ${row.usageCount} 条有效业务记录正在使用。停用后新业务将无法选择该项，历史数据仍显示中文名。`,
        okText: "确认停用",
        okButtonProps: { danger: true },
        cancelText: "取消",
        onOk: async () => {
          const ok = await performToggle(row, next);
          if (!ok) throw new Error("字典启停操作未完成");
        },
      });
      consumeConfirm(instance);
      return;
    }
    void performToggle(row, next);
  }

  async function handleBatchStatus(nextActive: boolean) {
    const ids = selectedRowKeys.map(String);
    if (ids.length === 0 || batchBusy) return;
    if (ids.length > 200) {
      message.warning("单次最多批量操作 200 项，请减少选中数量");
      return;
    }
    setBatchBusy(true);
    try {
      const data = await sendJson<{ updated: number }>(
        "/api/dictionaries/batch-status",
        "POST",
        { ids, isActive: nextActive },
      );
      message.success(`已${nextActive ? "启用" : "停用"} ${data?.updated ?? ids.length} 项`);
      setSelectedRowKeys([]);
      await afterMutate();
    } catch (e) {
      message.error((e as Error).message || "批量操作失败");
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleMove(row: DictManageRow, direction: "up" | "down") {
    if (reordering) return;
    const index = rows.findIndex((item) => item.id === row.id);
    if (index < 0) return;
    const plan = planMoveRow(rows, index, direction);
    if (!plan) return;
    setReordering(true);
    try {
      await sendJson("/api/dictionaries/reorder", "POST", { items: plan.items });
      message.success("排序已更新");
      await afterMutate();
    } catch (e) {
      message.error((e as Error).message || "调整排序失败");
    } finally {
      setReordering(false);
    }
  }

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    try {
      await downloadExcel(
        `/api/dictionaries/export?category=${encodeURIComponent(selected)}`,
        `字典_${selected}.xlsx`,
      );
    } catch (e) {
      message.error((e as Error).message || "导出失败");
    } finally {
      setExporting(false);
    }
  }

  const menuGroups = useMemo(() => buildCategoryMenuGroups(summaries), [summaries]);

  const menuItems: MenuProps["items"] = useMemo(
    () =>
      menuGroups.map((g) => ({
        type: "group" as const,
        key: `group-${g.group}`,
        label: g.label,
        children: g.items.map((item) => ({
          key: item.category,
          label: `${item.label} (${item.total ?? "—"})`,
        })),
      })),
    [menuGroups],
  );

  const mobileOptions = useMemo(
    () =>
      menuGroups.map((g) => ({
        label: g.label,
        options: g.items.map((item) => ({
          value: item.category,
          label: `${item.label} (${item.total ?? "—"})`,
        })),
      })),
    [menuGroups],
  );

  const displayRows = useMemo(() => {
    if (!isTree) return rows;
    const kw = appliedKeyword.trim().toLowerCase();
    if (!kw) return rows;
    return rows.filter(
      (r) => r.code.toLowerCase().includes(kw) || r.label.toLowerCase().includes(kw),
    );
  }, [isTree, rows, appliedKeyword]);

  const columns: ColumnsType<DictManageRow> = [
    { title: "名称", dataIndex: "label", width: 180 },
    {
      title: "编码",
      dataIndex: "code",
      width: 180,
      render: (v: string) => (
        <span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>{v}</span>
      ),
    },
    ...(isTree
      ? [
          {
            title: "父编码",
            dataIndex: "parentCode",
            width: 140,
            render: (v: string | null) => v ?? "—",
          },
        ]
      : []),
    {
      title: "状态",
      dataIndex: "isActive",
      width: 90,
      render: (v: boolean) =>
        v ? <Tag color="green">已启用</Tag> : <Tag color="default">已停用</Tag>,
    },
    {
      title: "业务引用",
      dataIndex: "usageCount",
      width: 100,
      render: (_: unknown, r: DictManageRow) =>
        isEditableCategory ? (
          <Button
            type="link"
            size="small"
            style={{ paddingInline: 0 }}
            onClick={() => setUsagesRow(r)}
          >
            {r.usageCount ?? 0}
          </Button>
        ) : (
          "—"
        ),
    },
    { title: "排序", dataIndex: "sort", width: 80 },
    {
      title: "更新时间",
      dataIndex: "updatedAt",
      width: 170,
      render: (v: string | undefined, r: DictManageRow) =>
        r.createdAt === "" || !v ? "—" : formatDateTime(v),
    },
    {
      title: "操作",
      key: "actions",
      width: isEditableCategory && sortMode ? 130 : 150,
      fixed: "right",
      render: (_: unknown, r: DictManageRow) => {
        if (!isEditableCategory || !canUpdate) return "—";
        if (sortMode) {
          const isFirst = rows[0]?.id === r.id;
          const isLast = rows[rows.length - 1]?.id === r.id;
          return (
            <Space size={0}>
              <Button
                type="link"
                size="small"
                disabled={isFirst || reordering}
                onClick={() => void handleMove(r, "up")}
              >
                上移
              </Button>
              <Button
                type="link"
                size="small"
                disabled={isLast || reordering}
                onClick={() => void handleMove(r, "down")}
              >
                下移
              </Button>
            </Space>
          );
        }
        return (
          <Space size={0} wrap>
            <Button
              type="link"
              size="small"
              onClick={() => {
                setEditTarget(r);
                setEditOpen(true);
              }}
            >
              编辑
            </Button>
            <Button
              type="link"
              size="small"
              danger={r.isActive}
              loading={rowBusyId === r.id}
              onClick={() => handleToggleActive(r, !r.isActive)}
            >
              {r.isActive ? "停用" : "启用"}
            </Button>
          </Space>
        );
      },
    },
  ];

  const pagination = isTree
    ? {
        pageSize: 100,
        showSizeChanger: true,
        pageSizeOptions: [50, 100, 200],
        showTotal: (t: number) => `共 ${t} 条`,
        size: "small" as const,
      }
    : {
        current: page,
        pageSize,
        total,
        showSizeChanger: true,
        pageSizeOptions: [20, 50, 100, 200],
        showTotal: (t: number) => `共 ${t} 条`,
        size: "small" as const,
        onChange: (p: number, ps: number) => {
          setPage(ps !== pageSize ? 1 : p);
          setPageSize(ps);
          setSelectedRowKeys([]);
        },
      };

  const rightContent = (
    <div style={{ minWidth: 0 }}>
      <div style={{ marginBottom: 12 }}>
        <Space wrap size={8} align="center">
          <Typography.Title level={4} style={{ margin: 0 }}>
            {categoryLabel}
          </Typography.Title>
          <Tag style={{ margin: 0 }}>{selected}</Tag>
          {isEditableCategory ? (
            <Tag color="green" style={{ margin: 0 }}>
              可维护
            </Tag>
          ) : spec?.deprecated ? (
            <Tag style={{ margin: 0 }}>历史归档</Tag>
          ) : (
            <Tag color="blue" style={{ margin: 0 }}>
              系统只读
            </Tag>
          )}
        </Space>
      </div>

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        title={spec?.readonly ? (spec.readonlyReason ?? spec.description) : (spec?.description ?? "")}
        description={
          spec?.deprecated
            ? "该类目已归档，仅供历史数据查阅，不支持编辑、启停或导入。"
            : undefined
        }
      />

      <Space wrap size={8} style={{ marginBottom: 12 }}>
        <Input.Search
          allowClear
          placeholder="搜索名称或编码"
          value={keyword}
          onChange={(e) => {
            const v = e.target.value;
            setKeyword(v);
            if (!v) {
              setAppliedKeyword("");
              setPage(1);
              setSelectedRowKeys([]);
            }
          }}
          onSearch={(v) => {
            setAppliedKeyword(v.trim());
            setPage(1);
            setSelectedRowKeys([]);
          }}
          style={{ width: isMobile ? "100%" : 240 }}
        />
        <Space size={6}>
          <Switch
            size="small"
            checked={isTree ? true : includeInactive}
            disabled={isTree}
            onChange={(v) => {
              setIncludeInactive(v);
              setPage(1);
              setSelectedRowKeys([]);
            }}
          />
          <span style={{ fontSize: 13 }}>显示已停用</span>
        </Space>
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => {
            void loadRows();
            void loadSummary();
          }}
        >
          刷新
        </Button>

        {isEditableCategory && canCreate ? (
          <>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              新建
            </Button>
            <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>
              导入
            </Button>
          </>
        ) : null}

        {isEditableCategory && canUpdate ? (
          <Space size={6}>
            <Switch
              size="small"
              checked={sortMode}
              onChange={(v) => {
                setSortMode(v);
                setSelectedRowKeys([]);
              }}
            />
            <span style={{ fontSize: 13 }}>调整排序</span>
          </Space>
        ) : null}

        {canReadLogs ? (
          <Button icon={<HistoryOutlined />} onClick={() => setChangeLogOpen(true)}>
            变更记录
          </Button>
        ) : null}

        {canExport ? (
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={() => void handleExport()}>
            导出
          </Button>
        ) : null}

        {isEditableCategory && canUpdate && selectedRowKeys.length > 0 ? (
          <>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              已选 {selectedRowKeys.length} 项
            </Typography.Text>
            <Button size="small" loading={batchBusy} onClick={() => void handleBatchStatus(true)}>
              批量启用
            </Button>
            <Popconfirm
              title="批量停用确认"
              description={`停用后历史数据仍显示中文名，确认批量停用选中的 ${selectedRowKeys.length} 项？`}
              okText="确定"
              cancelText="取消"
              onConfirm={() => handleBatchStatus(false)}
            >
              <Button size="small" danger loading={batchBusy}>
                批量停用
              </Button>
            </Popconfirm>
          </>
        ) : null}
      </Space>

      <Table<DictManageRow>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={displayRows}
        pagination={pagination}
        scroll={{ x: 1120 }}
        rowSelection={
          isEditableCategory && canUpdate && !sortMode
            ? {
                selectedRowKeys,
                onChange: (keys) => setSelectedRowKeys(keys),
              }
            : undefined
        }
      />
    </div>
  );

  return (
    <div data-testid="dict-manage-tab">
      {isMobile ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Select
            value={selected}
            onChange={handleSelectCategory}
            options={mobileOptions}
            style={{ width: "100%" }}
          />
          {rightContent}
        </div>
      ) : (
        <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
          <div
            data-testid="dict-category-menu-wrap"
            style={{
              width: 230,
              flexShrink: 0,
              borderRight: "1px solid #f0f0f0",
              paddingRight: 8,
            }}
          >
            <Menu
              mode="inline"
              selectedKeys={[selected]}
              items={menuItems}
              onClick={({ key }) => {
                const k = String(key);
                if (k !== selected) handleSelectCategory(k);
              }}
              style={{ borderInlineEnd: "none", background: "transparent" }}
            />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>{rightContent}</div>
        </div>
      )}

      <DictEditDrawer
        open={editOpen}
        dict={editTarget}
        onClose={() => {
          setEditOpen(false);
          setEditTarget(null);
        }}
        onSaved={handleMutated}
      />

      <CreateDictDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={handleMutated}
        defaultCategory={selected}
      />

      <DictImportModal
        category={selected}
        categoryLabel={categoryLabel}
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleMutated}
      />

      <DictChangeLogDrawer
        category={selected}
        categoryLabel={categoryLabel}
        open={changeLogOpen}
        onClose={() => setChangeLogOpen(false)}
      />

      <Drawer
        open={usagesRow !== null}
        onClose={() => setUsagesRow(null)}
        title={usagesRow ? `业务引用 · ${usagesRow.label}（${usagesRow.code}）` : "业务引用明细"}
        size={isMobile ? "100%" : 560}
        destroyOnHidden
      >
        {usagesRow ? <DictUsagesList key={usagesRow.id} dictId={usagesRow.id} /> : null}
      </Drawer>
    </div>
  );
}

function DictChangeLogDrawer({
  category,
  categoryLabel,
  open,
  onClose,
}: {
  category: string;
  categoryLabel: string;
  open: boolean;
  onClose: () => void;
}) {
  const { isMobile } = useResponsive();
  const [logId, setLogId] = useState<string | null>(null);

  return (
    <>
      <Drawer
        open={open}
        onClose={() => {
          setLogId(null);
          onClose();
        }}
        title={`变更记录 · ${categoryLabel}`}
        size={isMobile ? "100%" : 720}
        destroyOnHidden
      >
        <DictChangeLogList category={category} onSelectLog={setLogId} />
      </Drawer>
      <OperationLogDrawer logId={logId} onClose={() => setLogId(null)} />
    </>
  );
}

function DictChangeLogList({
  category,
  onSelectLog,
}: {
  category: string;
  onSelectLog: (id: string) => void;
}) {
  const { message } = AntdApp.useApp();
  const [logs, setLogs] = useState<OperationLogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const pageSize = 50;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    requestData<{ list: OperationLogRow[]; total: number }>(
      `/api/operation-logs?entity=Dictionary&dictCategory=${encodeURIComponent(category)}&page=${page}&pageSize=${pageSize}`,
    )
      .then((data) => {
        if (!alive) return;
        setLogs(data.list ?? []);
        setTotal(data.total ?? 0);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        message.error((e as Error).message || "加载变更记录失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [category, page, message]);

  const columns: ColumnsType<OperationLogRow> = [
    {
      title: "时间",
      dataIndex: "at",
      width: 170,
      render: (v: string) => formatDateTime(v),
    },
    {
      title: "动作",
      dataIndex: "action",
      width: 130,
      render: (v: string) => <Tag color={shortActionTone(v)}>{shortActionLabel(v)}</Tag>,
    },
    {
      title: "操作人",
      dataIndex: "actor",
      width: 130,
      render: (_: unknown, r: OperationLogRow) => r.actor?.name ?? "系统",
    },
    {
      title: "详情",
      key: "detail",
      width: 90,
      render: (_: unknown, r: OperationLogRow) => (
        <Button
          type="link"
          size="small"
          onClick={(e) => {
            e.stopPropagation();
            onSelectLog(r.id);
          }}
        >
          查看
        </Button>
      ),
    },
  ];

  return (
    <Table<OperationLogRow>
      rowKey="id"
      size="small"
      loading={loading}
      columns={columns}
      dataSource={logs}
      scroll={{ x: 560 }}
      onRow={(r) => ({
        onClick: () => onSelectLog(r.id),
        style: { cursor: "pointer" },
      })}
      pagination={{
        current: page,
        pageSize,
        total,
        showSizeChanger: false,
        size: "small",
        showTotal: (t) => `共 ${t} 条`,
        onChange: (p) => setPage(p),
      }}
    />
  );
}

function DictUsagesList({ dictId }: { dictId: string }) {
  const { message } = AntdApp.useApp();
  const [items, setItems] = useState<DictUsageItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const pageSize = 20;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    requestData<{ total: number; list: DictUsageItem[] }>(
      `/api/dictionaries/${encodeURIComponent(dictId)}/usages?page=${page}&pageSize=${pageSize}`,
    )
      .then((data) => {
        if (!alive) return;
        setItems(data.list ?? []);
        setTotal(data.total ?? 0);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        message.error((e as Error).message || "加载引用明细失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [dictId, page, message]);

  const columns: ColumnsType<DictUsageItem> = [
    { title: "名称", dataIndex: "title", width: 200 },
    { title: "说明", dataIndex: "subtitle", width: 180 },
    {
      title: "操作",
      key: "link",
      width: 100,
      render: (_: unknown, item: DictUsageItem) => <Link href={item.href}>打开记录</Link>,
    },
  ];

  return (
    <Table<DictUsageItem>
      rowKey="id"
      size="small"
      loading={loading}
      columns={columns}
      dataSource={items}
      scroll={{ x: 480 }}
      pagination={{
        current: page,
        pageSize,
        total,
        showSizeChanger: false,
        size: "small",
        showTotal: (t) => `共 ${t} 条`,
        onChange: (p) => setPage(p),
      }}
    />
  );
}
