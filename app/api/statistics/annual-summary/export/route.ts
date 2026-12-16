import ExcelJS from "exceljs";
import { err } from "@/server/http/api";
import { exportFileTimestamp } from "@/lib/shared/date-range";
import { attachmentHeader, exportMaxRows } from "@/server/services/export/excel";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import type {
  AnnualCustomerRow,
  AnnualOwnerRow,
  AnnualRegionRow,
  AnnualSummaryData
} from "@/lib/types/annual-summary";
import { annualSummaryQuerySchema } from "@/lib/validators/annual-summary";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";
import {
  getAnnualContractDetails,
  getAnnualInvoiceDetails,
  getAnnualPaymentDetails
} from "@/server/services/statistics/annual-summary-details";

type Cell = string | number | Date | null;
type Row = Record<string, Cell> & { __kind?: "total" | "note" };
type Column = { header: string; key: string; width: number; numFmt?: string };
type MetricRow = { contractCount: number; contractAmount: number; invoiceAmount: number; paymentAmount: number };

const money = "#,##0.00";
const columns = (...items: Array<[string, string, number, string?]>): Column[] =>
  items.map(([header, key, width, numFmt]) => ({ header, key, width, ...(numFmt ? { numFmt } : {}) }));

function addSheet(workbook: ExcelJS.Workbook, name: string, defs: Column[], rows: Row[]) {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = defs;
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).alignment = { vertical: "middle" };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  for (const def of defs) {
    if (def.numFmt) sheet.getColumn(def.key).numFmt = def.numFmt;
  }
  for (const row of rows) {
    const added = sheet.addRow(row);
    if (row.__kind === "total") {
      added.font = { bold: true };
      added.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1D5DB" } }; });
    } else if (row.__kind === "note") {
      added.font = { italic: true, color: { argb: "FF666666" } };
    }
  }
  return sheet;
}

function total(rows: MetricRow[]): MetricRow {
  return rows.reduce((sum, row) => ({
    contractCount: sum.contractCount + row.contractCount,
    contractAmount: sum.contractAmount + row.contractAmount,
    invoiceAmount: sum.invoiceAmount + row.invoiceAmount,
    paymentAmount: sum.paymentAmount + row.paymentAmount
  }), { contractCount: 0, contractAmount: 0, invoiceAmount: 0, paymentAmount: 0 });
}

function metricCells(row: MetricRow): Row {
  return {
    contractCount: row.contractCount,
    contractAmount: row.contractAmount,
    invoiceAmount: row.invoiceAmount,
    paymentAmount: row.paymentAmount
  };
}

function growth(value: number | null): string | number {
  return value === null ? "上年无有效基数" : value;
}

function ownerRows(rows: AnnualOwnerRow[]): Row[] {
  return rows.map((row) => ({ name: row.name, employeeNo: row.employeeNo, ...metricCells(row) }));
}

function customerRows(rows: AnnualCustomerRow[]): Row[] {
  return rows.map((row) => ({ name: row.name, code: row.code, ...metricCells(row) }));
}

function regionRows(rows: AnnualRegionRow[]): Row[] {
  return rows.map((row) => ({ name: row.name, customerCount: row.customerCount, ...metricCells(row) }));
}

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.EXPORT);
      const parsed = annualSummaryQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      const year = parsed.year ?? new Date().getFullYear();
      const data: AnnualSummaryData = await getAnnualSummary(user, year);
      const range = { from: new Date(data.range.from), to: new Date(data.range.to) };
      const maxRows = exportMaxRows();
      const [contracts, invoices, payments] = await Promise.all([
        getAnnualContractDetails(user, range, maxRows),
        getAnnualInvoiceDetails(user, range, maxRows),
        getAnnualPaymentDetails(user, range, maxRows)
      ]);
      const workbook = new ExcelJS.Workbook();
      workbook.creator = "qt-biz";
      workbook.created = new Date(data.generatedAt);

      addSheet(workbook, "年度总览", columns(
        ["指标", "metric", 24],
        ["本年", "current", 20],
        ["上年", "previous", 20],
        ["同比(%)", "growth", 18]
      ), [
        { metric: "合同额", current: data.overview.contractAmount, previous: data.previousOverview.contractAmount, growth: growth(data.yoy.contractAmount) },
        { metric: "已开票额", current: data.overview.invoiceAmount, previous: data.previousOverview.invoiceAmount, growth: growth(data.yoy.invoiceAmount) },
        { metric: "已回款额", current: data.overview.paymentAmount, previous: data.previousOverview.paymentAmount, growth: growth(data.yoy.paymentAmount) },
        { metric: "合同数", current: data.overview.contractCount, previous: data.previousOverview.contractCount, growth: growth(data.yoy.contractCount) },
        { metric: "新增客户", current: data.customerStats.newCount, previous: data.customerStats.previousNewCount, growth: growth(data.yoy.newCustomers) },
        { metric: "成交客户", current: data.customerStats.activeCount, previous: null, growth: "—" },
        { metric: "开票率(%)", current: data.overview.invoiceRate, previous: data.previousOverview.invoiceRate, growth: "—" },
        { metric: "已回款/已开票(%)", current: data.overview.paymentRate, previous: data.previousOverview.paymentRate, growth: "—" },
        { metric: "Top5客户集中度(%)", current: data.customerStats.top5Concentration, previous: null, growth: "—" },
        { metric: "期末逾期应收", current: data.aging.totalReceivable, previous: null, growth: "—" },
        { metric: "90+天逾期", current: data.aging.over90Amount, previous: null, growth: "—" },
        { metric: "统计范围", current: data.scopeLabel, previous: null, growth: "—", __kind: "note" },
        { metric: "数据截止", current: data.range.to, previous: null, growth: "—", __kind: "note" },
        { metric: "历史口径", current: data.historicalNote, previous: null, growth: "—", __kind: "note" }
      ]);

      addSheet(workbook, "月度趋势", columns(
        ["月份", "month", 14],
        ["合同额", "contractAmount", 18, money],
        ["已开票", "invoiceAmount", 18, money],
        ["已回款", "paymentAmount", 18, money]
      ), data.series.map((row) => ({ month: row.month, ...metricCells({ ...row, contractCount: 0 }) })));

      const metricColumns = columns(
        ["名称", "name", 28],
        ["合同数", "contractCount", 12],
        ["合同额", "contractAmount", 18, money],
        ["已开票", "invoiceAmount", 18, money],
        ["已回款", "paymentAmount", 18, money]
      );
      if (data.team) {
        const all = total(data.team);
        addSheet(workbook, "员工业绩", [
          { header: "负责人", key: "name", width: 22 },
          { header: "工号", key: "employeeNo", width: 14 },
          ...metricColumns.slice(1)
        ], [
          ...ownerRows(data.team),
          { name: "完整合计", employeeNo: null, ...metricCells(all), __kind: "total" }
        ]);
      }
      addSheet(workbook, "区域表现", [
        { header: "区域", key: "name", width: 28 },
        { header: "客户数", key: "customerCount", width: 12 },
        ...metricColumns.slice(1)
      ], [
        ...regionRows(data.regions),
        {
          name: "完整合计",
          customerCount: data.regions.reduce((sum, row) => sum + row.customerCount, 0),
          ...metricCells(total(data.regions)),
          __kind: "total"
        }
      ]);
      addSheet(workbook, "Top客户", [
        { header: "客户", key: "name", width: 30 },
        { header: "编号", key: "code", width: 18 },
        ...metricColumns.slice(1)
      ], [
        ...customerRows(data.customers),
        { name: "完整合计", code: null, ...metricCells(total(data.customers)), __kind: "total" }
      ]);

      addSheet(workbook, "服务与续签", columns(
        ["类别", "category", 16],
        ["项目", "name", 28],
        ["合同数", "contractCount", 14],
        ["合同额", "contractAmount", 20, money]
      ), [
        { category: "新签", name: "非续签合同", contractCount: data.contractStats.newCount, contractAmount: data.overview.contractAmount - data.contractStats.renewalAmount },
        { category: "续签", name: "renewedFromId 非空", contractCount: data.contractStats.renewalCount, contractAmount: data.contractStats.renewalAmount },
        ...data.contractStats.byServiceType.map((row) => ({ category: "服务类型", name: row.label, contractCount: row.contractCount, contractAmount: row.contractAmount })),
        { category: "服务类型", name: "完整合计", contractCount: data.overview.contractCount, contractAmount: data.overview.contractAmount, __kind: "total" }
      ]);

      addSheet(workbook, "逾期应收", columns(
        ["客户", "name", 30],
        ["逾期发票", "invoiceCount", 14],
        ["逾期应收", "totalReceivable", 20, money],
        ["90+天", "over90Amount", 20, money]
      ), [
        ...data.aging.customers.map((row) => ({ name: row.name, invoiceCount: row.invoiceCount, totalReceivable: row.totalReceivable, over90Amount: row.over90Amount })),
        { name: "完整合计", invoiceCount: data.aging.customers.reduce((sum, row) => sum + row.invoiceCount, 0), totalReceivable: data.aging.totalReceivable, over90Amount: data.aging.over90Amount, __kind: "total" },
        { name: "数据质量隔离", invoiceCount: data.aging.dataQualityExcludedInvoiceCount, totalReceivable: data.aging.dataQualityExcludedAmount, over90Amount: null, __kind: "note" }
      ]);

      addSheet(workbook, "合同明细", columns(
        ["合同号", "contractNo", 24],
        ["客户", "customerName", 28],
        ["服务类型", "serviceType", 18],
        ["负责人", "ownerName", 16],
        ["签约人", "signerName", 16],
        ["签约日期", "signDate", 16, "yyyy-mm-dd"],
        ["合同额", "amount", 18, money]
      ), [
        ...contracts.rows.map((row) => ({ ...row, signDate: new Date(row.signDate) })),
        { contractNo: contracts.truncated ? `完整总计（显示 ${contracts.rows.length}/${contracts.totalCount}）` : "完整总计", customerName: null, serviceType: null, ownerName: null, signerName: null, signDate: null, amount: contracts.totalAmount, __kind: "total" }
      ]);
      addSheet(workbook, "开票明细", columns(
        ["发票号", "invoiceNo", 24],
        ["客户", "customerName", 28],
        ["合同号", "contractNo", 24],
        ["负责人", "ownerName", 16],
        ["状态", "status", 16],
        ["开票日期", "actualIssueDate", 16, "yyyy-mm-dd"],
        ["开票额", "amount", 18, money]
      ), [
        ...invoices.rows.map((row) => ({ ...row, actualIssueDate: new Date(row.actualIssueDate) })),
        { invoiceNo: invoices.truncated ? `完整总计（显示 ${invoices.rows.length}/${invoices.totalCount}）` : "完整总计", customerName: null, contractNo: null, ownerName: null, status: null, actualIssueDate: null, amount: invoices.totalAmount, __kind: "total" }
      ]);
      addSheet(workbook, "回款明细", columns(
        ["回款单号", "paymentNo", 24],
        ["客户", "customerName", 28],
        ["合同号", "contractNo", 24],
        ["发票号", "invoiceNo", 24],
        ["负责人", "ownerName", 16],
        ["状态", "status", 16],
        ["回款日期", "receivedAt", 16, "yyyy-mm-dd"],
        ["回款额", "amount", 18, money]
      ), [
        ...payments.rows.map((row) => ({ ...row, receivedAt: new Date(row.receivedAt) })),
        { paymentNo: payments.truncated ? `完整总计（显示 ${payments.rows.length}/${payments.totalCount}）` : "完整总计", customerName: null, contractNo: null, invoiceNo: null, ownerName: null, status: null, receivedAt: null, amount: payments.totalAmount, __kind: "total" }
      ]);

      const buffer = await workbook.xlsx.writeBuffer();
      const scope = data.scope === "COMPANY" ? "company" : "personal";
      return new Response(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachmentHeader(`年度业绩总结_${year}_${scope}_${exportFileTimestamp()}.xlsx`),
          "Cache-Control": "no-store"
        }
      });
    } catch (error) {
      return err(error);
    }
  });
}
