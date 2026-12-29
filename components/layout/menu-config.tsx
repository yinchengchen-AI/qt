import {
  DashboardOutlined,
  AreaChartOutlined,
  SettingOutlined,
  BellOutlined,
  AppstoreOutlined,
  AccountBookOutlined,
  IdcardOutlined,
} from "@ant-design/icons";
import { ACTION, RESOURCE, type Action, type Resource } from "@/lib/shared/permissions";

export type MenuItem = {
  path: string;
  name: string;
  icon?: React.ReactNode;
  /** 访问该菜单项所需的资源/动作;不配置则默认对所有角色可见 */
  permission?: { resource: Resource; action: Action };
  children?: Omit<MenuItem, "children">[];
};

/** 判断登录用户是否拥有某项 resource+action */
function hasMenuPermission(
  permissions: { resource: Resource; actions: Action[] }[],
  required: { resource: Resource; action: Action } | undefined
): boolean {
  if (!required) return true;
  return permissions.some(
    (p) => p.resource === required.resource && p.actions.includes(required.action)
  );
}

/** 根据用户权限过滤菜单:无 permission 默认放行,父组仅在至少一个子项可见时保留 */
export function filterMenu(
  items: MenuItem[],
  permissions: { resource: Resource; actions: Action[] }[]
): MenuItem[] {
  return items.reduce<MenuItem[]>((acc, item) => {
    if (item.children && item.children.length > 0) {
      const children = item.children.filter((c) => hasMenuPermission(permissions, c.permission));
      if (children.length === 0) return acc;
      acc.push({ ...item, children });
    } else if (hasMenuPermission(permissions, item.permission)) {
      acc.push(item);
    }
    return acc;
  }, []);
}

export const MENU: MenuItem[] = [
  { path: "/dashboard", name: "工作台", icon: <DashboardOutlined /> },  // 无 permission: 所有角色可见
  {
    path: "/customers",
    name: "业务",
    icon: <AppstoreOutlined />,
    children: [
      { path: "/customers", name: "客户管理", permission: { resource: RESOURCE.CUSTOMER, action: ACTION.READ } },
      { path: "/contracts/workbench", name: "合同工作台", permission: { resource: RESOURCE.CONTRACT, action: ACTION.READ } },
      { path: "/contracts", name: "合同管理", permission: { resource: RESOURCE.CONTRACT, action: ACTION.READ } }
    ]
  },
  {
    path: "/invoices",
    name: "财务",
    icon: <AccountBookOutlined />,
    children: [
      { path: "/invoices", name: "开票管理", permission: { resource: RESOURCE.INVOICE, action: ACTION.READ } },
      { path: "/payments", name: "回款管理", permission: { resource: RESOURCE.PAYMENT, action: ACTION.READ } },
      { path: "/payments/reconciliation", name: "对账中心", permission: { resource: RESOURCE.RECONCILIATION, action: ACTION.READ } }
    ]
  },
  {
    path: "/statistics",
    name: "统计分析",
    icon: <AreaChartOutlined />,
    children: [
      { path: "/statistics/overview", name: "总览", permission: { resource: RESOURCE.STATISTICS, action: ACTION.READ } },
      { path: "/statistics/annual-summary", name: "年度总结", permission: { resource: RESOURCE.STATISTICS, action: ACTION.READ } },
      { path: "/statistics/aging", name: "账龄分析", permission: { resource: RESOURCE.STATISTICS, action: ACTION.READ } },
      { path: "/statistics/performance", name: "业绩排行", permission: { resource: RESOURCE.STATISTICS, action: ACTION.READ } },
      { path: "/statistics/data-quality", name: "异常数据", permission: { resource: RESOURCE.STATISTICS, action: ACTION.READ } },
    ]
  },
  // 通知中心:消息与公告统一入口 (/messages 内 Tabs 切换)
  {
    path: "/messages",
    name: "通知中心",
    icon: <BellOutlined />,
    permission: { resource: RESOURCE.MESSAGE, action: ACTION.READ }
  },
  {
    path: "/admin/users",
    name: "员工管理",
    icon: <IdcardOutlined />,
    children: [
      { path: "/admin/users", name: "员工列表", permission: { resource: RESOURCE.USER, action: ACTION.CREATE } },
      { path: "/admin/roles", name: "角色权限", permission: { resource: RESOURCE.ROLE, action: ACTION.CREATE } },
      { path: "/admin/departments", name: "部门管理", permission: { resource: RESOURCE.DEPARTMENT, action: ACTION.CREATE } }
    ]
  },
  {
    path: "/admin",
    name: "系统",
    icon: <SettingOutlined />,
    children: [
      { path: "/admin/system", name: "系统概览", permission: { resource: RESOURCE.SYSTEM_OPS, action: ACTION.READ } },
      { path: "/admin/dictionaries", name: "字典与参数", permission: { resource: RESOURCE.SYSTEM_CONFIG, action: ACTION.READ } },
      { path: "/admin/operation-logs", name: "审计日志", permission: { resource: RESOURCE.OPERATION_LOG, action: ACTION.READ } },
      { path: "/admin/trash", name: "回收与归档", permission: { resource: RESOURCE.SYSTEM_DATA, action: ACTION.READ } },
      { path: "/admin/ai-usage", name: "AI 用量与任务", permission: { resource: RESOURCE.AI_USAGE, action: ACTION.READ } }
    ]
  }
];

export function findSelectedKey(pathname: string): { key: string; open: string[] } {
  for (const item of MENU) {
    if (item.children?.some((c) => pathname.startsWith(c.path))) {
      return { key: pathname, open: [`${item.path}__group`] };
    }
    // 仅顶层叶子项走精确匹配;有子项的分组(如 path 同为 /admin/users 的员工管理)优先匹配 children
    if (!item.children?.length && item.path === pathname) {
      return { key: item.path, open: [] };
    }
  }
  return { key: pathname, open: [] };
}
