import { describe, expect, it } from "vitest";

async function loadNav() {
  return import("@/lib/layout/mobile-nav").catch(() => null);
}

describe("getMobileNavItems", () => {
  it("FINANCE 固定返回工作台/开票/回款/对账/消息 5 项且 key/href 唯一", async () => {
    const nav = await loadNav();
    expect(nav).not.toBeNull();
    if (!nav) return;
    const items = nav.getMobileNavItems({ roleCode: "FINANCE", permissions: [] });
    expect(items).toEqual([
      { key: "dashboard", label: "工作台", href: "/dashboard", iconKey: "dashboard" },
      { key: "invoices", label: "开票", href: "/invoices", iconKey: "invoice" },
      { key: "payments", label: "回款", href: "/payments", iconKey: "payment" },
      { key: "reconciliation", label: "对账", href: "/payments/reconciliation", iconKey: "reconciliation" },
      { key: "messages", label: "消息", href: "/messages", iconKey: "message" },
    ]);
    expect(new Set(items.map((item) => item.key)).size).toBe(5);
    expect(new Set(items.map((item) => item.href)).size).toBe(5);
  });

  it.each(["ADMIN", "SALES", "EXPERT", "OPS", null, undefined])("非 FINANCE（%s）保留原 4 项", async (roleCode) => {
    const nav = await loadNav();
    expect(nav).not.toBeNull();
    if (!nav) return;
    expect(nav.getMobileNavItems({ roleCode })).toEqual([
      { key: "dashboard", label: "工作台", href: "/dashboard", iconKey: "dashboard" },
      { key: "contracts", label: "合同", href: "/contracts", iconKey: "contract" },
      { key: "messages", label: "消息", href: "/messages", iconKey: "message" },
      { key: "workbench", label: "我的", href: "/contracts/workbench", iconKey: "workbench" },
    ]);
  });
});

describe("getActiveMobileNavKey", () => {
  it("按 segment boundary 和最长 href 选中，保留我的/合同与对账/回款分组行为", async () => {
    const nav = await loadNav();
    expect(nav).not.toBeNull();
    if (!nav) return;
    const finance = nav.getMobileNavItems({ roleCode: "FINANCE" });
    const regular = nav.getMobileNavItems({ roleCode: "SALES" });
    const cases = [
      ["/contracts/workbench", regular, "workbench"],
      ["/contracts/123", regular, "contracts"],
      ["/contracts", regular, "contracts"],
      ["/invoices", regular, null],
      ["/contracts-foo", regular, null],
      ["/payments/reconciliation", finance, "reconciliation"],
      ["/payments/reconciliation/detail", finance, "reconciliation"],
      ["/payments/123", finance, "payments"],
      ["/payments-foo", finance, null],
      ["/messages", finance, "messages"],
      [null, finance, null],
      [undefined, finance, null],
    ] as const;
    for (const [pathname, items, expected] of cases) {
      expect(nav.getActiveMobileNavKey(pathname, items), String(pathname)).toBe(expected);
    }
  });
});
