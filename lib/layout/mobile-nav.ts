export type MobileNavIconKey = "dashboard" | "contract" | "workbench" | "message" | "invoice" | "payment" | "reconciliation";

export type MobileNavItem = {
  key: string;
  label: string;
  href: string;
  iconKey: MobileNavIconKey;
};

export function getMobileNavItems(input: { roleCode?: string | null; permissions?: unknown } = {}): MobileNavItem[] {
  if (input.roleCode === "FINANCE") {
    return [
      { key: "dashboard", label: "工作台", href: "/dashboard", iconKey: "dashboard" },
      { key: "invoices", label: "开票", href: "/invoices", iconKey: "invoice" },
      { key: "payments", label: "回款", href: "/payments", iconKey: "payment" },
      { key: "reconciliation", label: "对账", href: "/payments/reconciliation", iconKey: "reconciliation" },
      { key: "messages", label: "消息", href: "/messages", iconKey: "message" },
    ];
  }
  return [
    { key: "dashboard", label: "工作台", href: "/dashboard", iconKey: "dashboard" },
    { key: "contracts", label: "合同", href: "/contracts", iconKey: "contract" },
    { key: "messages", label: "消息", href: "/messages", iconKey: "message" },
    { key: "workbench", label: "我的", href: "/contracts/workbench", iconKey: "workbench" },
  ];
}

export function getActiveMobileNavKey(
  pathname: string | null | undefined,
  items: readonly MobileNavItem[],
): string | null {
  if (!pathname) return null;
  let active: MobileNavItem | null = null;
  for (const item of items) {
    const matches = pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (matches && (!active || item.href.length > active.href.length)) active = item;
  }
  return active?.key ?? null;
}
