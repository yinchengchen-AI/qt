"use client";
import { ProTable, type ActionType, type ProColumns } from "@ant-design/pro-components";
import { App as AntdApp, Button, Space, Switch, Tag, Tree, Typography } from "antd";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import useSWR from "swr";
import { Page } from "@/components/ui/page";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { PageHeader } from "@/components/ui/page-header";

const { Text } = Typography;

type Department = {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  sort: number;
  isActive: boolean;
  memberCount: number;
  children?: Department[];
};

type TreeNode = {
  key: string;
  title: React.ReactNode;
  children: TreeNode[];
};

export default function DepartmentsPage() {
  const actionRef = useRef<ActionType>(undefined);
  const { isMobile } = useResponsive();
  const router = useRouter();
  const { message } = AntdApp.useApp();
  const [view, setView] = useState<"tree" | "list">("tree");
  const [includeInactive, setIncludeInactive] = useState(false);
  // 走 tree=true 拿嵌套结构;列表视图客户端递归展平
  const { data: departmentResponse, isLoading: loading, mutate: reload } = useSWR<{ tree: Department[] }>(
    `/api/departments?pageSize=500&tree=true&includeInactive=${includeInactive}`,
    async (url: string) => {
      const r = await fetch(url, { credentials: "include" });
      const j = await r.json();
      if (j.code !== 0) throw new Error(j.message);
      return j.data ?? { tree: [] };
    },
    { refreshInterval: 0 }
  );
  const data = departmentResponse?.tree ?? [];
  const flatten = (nodes: Department[]): Department[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);

  async function onDelete(d: Department) {
    if (d.memberCount > 0 || (d.children && d.children.length > 0)) {
      message.error("该部门仍有子部门或成员，无法删除，请先处理后再试");
      return;
    }
    const r = await fetch(`/api/departments/${d.id}`, { method: "DELETE", credentials: "include" });
    const j = await r.json();
    if (j.code !== 0) return message.error(j.message);
    message.success("部门已删除");
    reload();
  }

  const columns: ProColumns<Department>[] = [
    { title: "代码", dataIndex: "code", width: 140 },
    { title: "名称", dataIndex: "name", width: 200 },
    {
      title: "层级",
      dataIndex: "depth",
      width: 100,
      render: (_, r) => {
        // 用 parentId 简单算深度
        let d = 0;
        let cur: string | null | undefined = r.parentId;
        // 列表视图是 flatten 后的全树,parent map 也要用同一个源,否则子部门层级算不出来
        const map = new Map(flatten(data).map((x) => [x.id, x.parentId] as const));
        while (cur) {
          d++;
          if (d > 10) break;
          cur = map.get(cur) ?? null;
        }
        return <Tag color="blue">{d === 0 ? "顶级" : `${d} 级`}</Tag>;
      }
    },
    {
      title: "成员",
      dataIndex: "memberCount",
      width: 100,
      render: (_: unknown, r: Department) => <Tag color={r.memberCount > 0 ? "green" : "default"}>{r.memberCount}</Tag>
    },
    {
      title: "子部门",
      dataIndex: "id",
      width: 100,
      render: (_: unknown, r: Department) => {
        const n = (r.children ?? []).length;
        return <Tag color={n > 0 ? "blue" : "default"}>{n}</Tag>;
      }
    },
    {
      title: "状态",
      dataIndex: "isActive",
      width: 80,
      render: (_, r) => (
        <Tag color={r.isActive ? "green" : "default"}>{r.isActive ? "启用" : "停用"}</Tag>
      )
    },
    {
      title: "操作",
      width: 200,
      fixed: "right",
      render: (_, r) => (
        <Space size="small">
          <Button type="link" size="small" onClick={() => router.push(`/admin/departments/${r.id}`)}>
            详情
          </Button>
          <Button type="link" size="small" onClick={() => router.push(`/admin/departments/${r.id}/edit`)}>
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            danger
            disabled={r.memberCount > 0 || (r.children && r.children.length > 0)}
            onClick={() => onDelete(r)}
          >
            删除
          </Button>
        </Space>
      )
    }
  ];

  // 树形展示的 treeSelectable 转换
  const renderTitle = (d: Department) => (
    <Space size={4}>
      <Text strong={!d.parentId}>{d.name}</Text>
      <Text type="secondary" style={{ fontSize: 11 }}>({d.code})</Text>
      {!d.isActive && <Tag>停用</Tag>}
      {d.memberCount > 0 && (
        <Tag color="green" style={{ marginLeft: 4 }}>
          {d.memberCount} 人
        </Tag>
      )}
      {d.children && d.children.length > 0 && (
        <Tag color="blue">{d.children.length} 子</Tag>
      )}
    </Space>
  );
  // antd Tree 要求每层节点都有 key;原代码只给顶层加 key,子节点直接用裸对象,以前 children 永远 undefined 才没暴露
  const buildTreeNode = (d: Department): TreeNode => ({
    key: d.id,
    title: renderTitle(d),
    children: (d.children ?? []).map(buildTreeNode)
  });
  const treeData: TreeNode[] = data.map(buildTreeNode);

  return (
    <Page>
      <PageHeader
        title="部门管理"
        subtitle="支持任意层级嵌套；存在子部门或成员时不可删除"
        actions={
          <Space>
            <Switch
              size="small"
              checked={view === "tree"}
              onChange={(v) => setView(v ? "tree" : "list")}
              checkedChildren="树形"
              unCheckedChildren="列表"
            />
            <Switch
              size="small"
              checked={includeInactive}
              onChange={setIncludeInactive}
              checkedChildren="含停用"
              unCheckedChildren="仅启用"
            />
            <Button type="primary" onClick={() => router.push("/admin/departments/new")}>
              新建部门
            </Button>
          </Space>
        }
      />

      {view === "tree" ? (
        <div
          style={{
            background: "var(--qt-bg)",
            border: "1px solid var(--qt-border-soft)",
            borderRadius: 8,
            padding: 16,
            minHeight: 200
          }}
        >
          {loading ? (
            <Text type="secondary">加载中...</Text>
          ) : (data ?? []).length === 0 ? (
            <Text type="secondary">暂无部门。点右上角\"新建部门\"开始。</Text>
          ) : (
            <Tree treeData={treeData} defaultExpandAll selectable={false} />
          )}
        </div>
      ) : (
        <ProTable<Department> actionRef={actionRef}
          rowKey="id"
          loading={loading}
          columns={columns}
          search={false}
          scroll={{ x: 'max-content' }}
          cardBordered={false}
          sticky={isMobile}
          options={{ reload: () => actionRef.current?.reload?.(), density: !isMobile, fullScreen: !isMobile }}
          pagination={{ defaultPageSize: 50, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
          dataSource={flatten(data)}
        />
      )}
    </Page>
  );
}
