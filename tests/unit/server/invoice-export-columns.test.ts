// 发票导出列映射契约 (2A):
//   - 独立"申请单号"列取 applicationNo
//   - "发票号"列只填正式号 invoiceNo, 未开正式号时留空 (不再回填申请单号)
//   - "合同号"列取合同号 (listInvoices 已拍平 contractNo)
//   - "到期日"列按 YYYY-MM-DD 导出
import { describe, it, expect } from "vitest";
import { INVOICE_EXPORT_COLUMNS } from "@/server/services/invoice/export-columns";
import { formatDate } from "@/lib/shared/format";

const col = (header: string) => {
  const c = INVOICE_EXPORT_COLUMNS.find((c) => c.header === header);
  if (!c) throw new Error(`缺少导出列: ${header}`);
  return c;
};

// 模拟一行导出数据: 未开正式号 (invoiceNo=null) 与已开正式号两种
const unissued = {
  applicationNo: "QT-INV-2026-0001",
  invoiceNo: null,
  contractNo: "HT-2026-001",
  dueDate: "2026-06-30T16:00:00.000Z"
} as Record<string, unknown>;

const issued = {
  applicationNo: "QT-INV-2026-0002",
  invoiceNo: "01100210031112345678",
  contractNo: "HT-2026-002",
  dueDate: null
} as Record<string, unknown>;

const render = (header: string, row: Record<string, unknown>) => {
  const c = col(header);
  const raw = row[c.key as string];
  return c.formatter ? c.formatter(raw, row) : (raw ?? "");
};

describe("发票导出列映射", () => {
  it("存在独立的申请单号列, 取 applicationNo", () => {
    expect(col("申请单号").key).toBe("applicationNo");
    expect(render("申请单号", unissued)).toBe("QT-INV-2026-0001");
  });

  it("未开正式号行: 发票号列为空串 (不回填申请单号)", () => {
    expect(render("发票号", unissued)).toBe("");
  });

  it("已开正式号行: 发票号列 = 正式号, 申请单号列 = 申请单号, 两列各自独立", () => {
    expect(render("发票号", issued)).toBe("01100210031112345678");
    expect(render("申请单号", issued)).toBe("QT-INV-2026-0002");
  });

  it("合同号列取合同号", () => {
    expect(col("合同号").key).toBe("contractNo");
    expect(render("合同号", unissued)).toBe("HT-2026-001");
  });

  it("到期日列按列表日期格式 (YYYY-MM-DD) 导出, 空值留空", () => {
    // 与现有"申请日/实际开票日"列同一 formatDate 口径; 不锁死具体日期避免测试机时区差异
    expect(render("到期日", unissued)).toBe(formatDate(unissued.dueDate as string));
    expect(render("到期日", unissued)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(render("到期日", issued)).toBe("");
  });
});
