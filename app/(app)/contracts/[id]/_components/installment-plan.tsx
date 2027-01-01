import { Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import { CurrencyCell, DateCell } from "@/components/ui/table-cells";
import { formatCurrency } from "@/lib/shared/format";

type SafeInstallmentRow = {
  key: string;
  phase: string;
  amount: number | null;
  dueDate: string | null;
  condition: string;
};

function normalizeRows(plan: unknown[]): SafeInstallmentRow[] {
  return plan.map((value, index) => {
    const row = typeof value === "object" && value !== null
      ? value as { phase?: unknown; amount?: unknown; dueDate?: unknown; condition?: unknown }
      : {};
    return {
      key: `installment-${index}`,
      phase: typeof row.phase === "string" && row.phase ? row.phase : "-",
      amount: typeof row.amount === "number" && Number.isFinite(row.amount) ? row.amount : null,
      dueDate: typeof row.dueDate === "string" && row.dueDate ? row.dueDate : null,
      condition: typeof row.condition === "string" && row.condition ? row.condition : "-",
    };
  });
}

export function InstallmentPlanSection({ plan, totalAmount }: { plan: unknown; totalAmount: number | string }) {
  if (!Array.isArray(plan) || plan.length === 0) return null;
  const rows = normalizeRows(plan);
  const sumCents = rows.reduce((sum, row) => sum + (row.amount === null ? 0 : Math.round(row.amount * 100)), 0);
  const columns: ColumnsType<SafeInstallmentRow> = [
    { title: "阶段", dataIndex: "phase", width: 180 },
    { title: "金额", dataIndex: "amount", width: 140, render: (value: number | null) => <CurrencyCell value={value} /> },
    { title: "计划日期", dataIndex: "dueDate", width: 160, render: (value: string | null) => <DateCell value={value} /> },
    { title: "条件", dataIndex: "condition" },
  ];
  return (
    <section style={{ marginTop: 16 }} aria-label="分期计划">
      <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>分期计划</h3>
      <Table
        rowKey="key"
        size="small"
        pagination={false}
        dataSource={rows}
        columns={columns}
        scroll={{ x: "max-content" }}
      />
      <div style={{ display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: 16, marginTop: 12, fontSize: 13 }}>
        <span>合计金额：<strong>{formatCurrency(sumCents / 100)}</strong></span>
        <span>合同总额：<strong>{formatCurrency(totalAmount)}</strong></span>
      </div>
    </section>
  );
}
