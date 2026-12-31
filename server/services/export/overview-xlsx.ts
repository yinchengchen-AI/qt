import ExcelJS from "exceljs";
import { businessIsoDate } from "@/lib/shared/business-date";
import type { CustomerRankItem, StatsOverviewData } from "@/lib/types/statistics-overview";
import { roundMoney2 } from "@/server/services/statistics/receivable-position";
import { capCustomerGroupsForExport, capRegionsForExport } from "@/server/services/statistics/overview-analysis";

const FILL_HEADER: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } };
const FILL_TOTAL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD1D5DB" } };

type ColSpec = { header: string; key: string; width: number };
function addSheet(wb: ExcelJS.Workbook, name: string, cols: ColSpec[]): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name);
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = FILL_HEADER;
  ws.getRow(1).alignment = { vertical: "middle", horizontal: "left" };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return ws;
}

function styleTotalRow(row: ExcelJS.Row, currencyCols: number[]) {
  row.font = { bold: true };
  row.fill = FILL_TOTAL;
  for (const c of currencyCols) row.getCell(c).numFmt = "#,##0.00";
}

function numFmtForUnit(unit: string): string {
  return unit === "%" ? "0.00" : unit === "元" ? "#,##0.00" : "#,##0";
}

function presetLabel(preset: StatsOverviewData["period"]["preset"]): string {
  if (preset === "month") return "本月";
  if (preset === "quarter") return "本季";
  if (preset === "year") return "本年";
  return "自定义区间";
}

/** 5-sheet 统计分析导出：与页面同一 StatsOverviewData / base，数值为原生数字单元格，各明细 sheet 行合计严格等于总盘。 */
export async function buildOverviewXlsxBuffer(input: {
  data: StatsOverviewData;
  customers: CustomerRankItem[];
  maxRows: number;
}): Promise<Buffer> {
  const { data, customers, maxRows } = input;
  const wb = new ExcelJS.Workbook();

  const ws1 = addSheet(wb, "核心指标", [
    { header: "类别", key: "category", width: 14 },
    { header: "指标", key: "name", width: 28 },
    { header: "数值", key: "value", width: 22 },
    { header: "单位", key: "unit", width: 8 },
    { header: "口径与说明", key: "note", width: 76 }
  ]);
  const rangeText = `${businessIsoDate(new Date(data.period.from))} ~ ${businessIsoDate(new Date(data.period.to))}`;
  type KpiRow = { category: string; name: string; value: number | null; unit: string; note: string };
  const kpiRows: KpiRow[] = [
    { category: "区间说明", name: "统计预设", value: null, unit: "", note: presetLabel(data.period.preset) },
    { category: "区间说明", name: "统计区间（含首尾）", value: null, unit: "", note: rangeText },
    { category: "区间说明", name: "数据范围", value: null, unit: "", note: data.meta.scopeLabel },
    { category: "区间流量", name: "新签合同额", value: data.flow.contract.amount, unit: "元", note: `签订日落在区间内，ACTIVE/CLOSED 非迁移零元合同；${data.flow.contract.count} 份；${data.period.comparisonLabel}上期金额 ${data.flow.contract.previousAmount} 元` },
    { category: "区间流量", name: "已开票净额", value: data.flow.invoice.amount, unit: "元", note: `实际开票日落在区间内，ISSUED/RED_FLUSHED 净额；${data.flow.invoice.count} 条记录（含负数红冲 ${data.flow.invoice.negativeCount} 张）；${data.period.comparisonLabel}上期金额 ${data.flow.invoice.previousAmount} 元` },
    { category: "区间流量", name: "已回款额", value: data.flow.payment.amount, unit: "元", note: `到账日落在区间内，CONFIRMED/RECONCILED；${data.flow.payment.count} 笔；${data.period.comparisonLabel}上期金额 ${data.flow.payment.previousAmount} 元` },
    { category: "区间流量", name: "新签合同额增长率", value: data.flow.contract.growthRate, unit: "%", note: `${data.period.comparisonLabel}；上期金额 ≤0 时为空，不伪造百分比` },
    { category: "区间流量", name: "已开票净额增长率", value: data.flow.invoice.growthRate, unit: "%", note: `${data.period.comparisonLabel}；上期金额 ≤0 时为空` },
    { category: "区间流量", name: "已回款额增长率", value: data.flow.payment.growthRate, unit: "%", note: `${data.period.comparisonLabel}；上期金额 ≤0 时为空` },
    { category: "时点应收", name: "未收发票余额", value: data.receivables.totalOpenAmount, unit: "元", note: `截至区间末时点（${data.receivables.asOf}），按当前状态回算；= 逾期 + 未到期 + 异常隔离，不含未挂票预收款` },
    { category: "时点应收", name: "其中：逾期应收", value: data.receivables.overdueAmount, unit: "元", note: `逾期四桶之和，${data.receivables.overdueInvoiceCount} 张发票` },
    { category: "时点应收", name: "其中：未到期应收", value: data.receivables.notDueAmount, unit: "元", note: `基准日晚于时点，${data.receivables.notDueInvoiceCount} 张发票` },
    { category: "时点应收", name: "其中：异常隔离金额", value: data.receivables.dataQualityExcludedAmount, unit: "元", note: `数据质量隔离未收，${data.receivables.dataQualityExcludedInvoiceCount} 张发票，不计入逾期` },
    { category: "时点应收", name: "逾期占未收比例", value: data.receivables.overdueRatio, unit: "%", note: "逾期应收 ÷ 未收发票余额" },
    { category: "同群转化", name: "同群累计已开票净额", value: data.conversion.invoicedAmount, unit: "元", note: `本区间新签的 ${data.conversion.contractCount} 份合同截至区间末累计开票净额` },
    { category: "同群转化", name: "同群累计已回款", value: data.conversion.paidAmount, unit: "元", note: "同一批新签合同截至区间末按合同汇总回款" },
    { category: "同群转化", name: "同群开票覆盖率", value: data.conversion.invoiceCoverageRate, unit: "%", note: "同群累计开票净额 ÷ 本区间新签合同额；分母为 0 时为空" },
    { category: "同群转化", name: "同群回款达成率", value: data.conversion.paymentAchievementRate, unit: "%", note: "同群累计已回款 ÷ 本区间新签合同额；含预收款可能超过 100%，分母为 0 时为空" },
    { category: "同群转化", name: "同群回款占已开票比", value: data.conversion.invoicedPaymentRatio, unit: "%", note: "同群累计回款 ÷ 同群累计开票净额；开票为 0 时为空" }
  ];
  for (const r of kpiRows) {
    const row = ws1.addRow(r);
    if (r.value !== null) row.getCell(3).numFmt = numFmtForUnit(r.unit);
    row.getCell(5).alignment = { wrapText: true, vertical: "middle" };
  }

  const ws2 = addSheet(wb, "趋势明细", [
    { header: "区间段", key: "label", width: 14 },
    { header: "开始日期", key: "start", width: 14 },
    { header: "结束日期", key: "end", width: 14 },
    { header: "新签合同额", key: "contractAmount", width: 20 },
    { header: "已开票净额", key: "invoiceAmount", width: 20 },
    { header: "已回款额", key: "paymentAmount", width: 20 }
  ]);
  ws2.getColumn(4).numFmt = "#,##0.00";
  ws2.getColumn(5).numFmt = "#,##0.00";
  ws2.getColumn(6).numFmt = "#,##0.00";
  for (const t of data.trend) {
    ws2.addRow({
      label: t.label,
      start: businessIsoDate(new Date(t.start)),
      end: businessIsoDate(new Date(t.end)),
      contractAmount: t.contractAmount,
      invoiceAmount: t.invoiceAmount,
      paymentAmount: t.paymentAmount
    });
  }
  const total2 = ws2.addRow({
    label: "合计",
    start: "",
    end: "",
    contractAmount: data.flow.contract.amount,
    invoiceAmount: data.flow.invoice.amount,
    paymentAmount: data.flow.payment.amount
  });
  styleTotalRow(total2, [4, 5, 6]);

  const ws3 = addSheet(wb, "区域分析", [
    { header: "区域", key: "label", width: 26 },
    { header: "区间新签份数", key: "contractCount", width: 14 },
    { header: "成交客户数", key: "dealCustomerCount", width: 14 },
    { header: "新签合同额", key: "contractAmount", width: 20 },
    { header: "已开票净额", key: "invoiceAmount", width: 20 },
    { header: "已回款额", key: "paymentAmount", width: 20 }
  ]);
  const regions = capRegionsForExport(data.breakdown.regions, maxRows);
  for (const r of regions) {
    ws3.addRow({
      label: r.label,
      contractCount: r.contractCount,
      dealCustomerCount: r.dealCustomerCount,
      contractAmount: r.contractAmount,
      invoiceAmount: r.invoiceAmount,
      paymentAmount: r.paymentAmount
    });
  }
  const total3 = ws3.addRow({
    label: "合计",
    contractCount: data.flow.contract.count,
    dealCustomerCount: data.breakdown.regions.reduce((s, r) => s + r.dealCustomerCount, 0),
    contractAmount: data.flow.contract.amount,
    invoiceAmount: data.flow.invoice.amount,
    paymentAmount: data.flow.payment.amount
  });
  styleTotalRow(total3, [4, 5, 6]);
  for (let i = 2; i <= ws3.rowCount; i++) {
    ws3.getRow(i).getCell(2).numFmt = "#,##0";
    ws3.getRow(i).getCell(3).numFmt = "#,##0";
  }

  const ws4 = addSheet(wb, "客户贡献", [
    { header: "客户名称", key: "name", width: 34 },
    { header: "客户编号", key: "code", width: 18 },
    { header: "区域", key: "regionLabel", width: 24 },
    { header: "区间新签份数", key: "contractCount", width: 14 },
    { header: "新签合同额", key: "contractAmount", width: 20 },
    { header: "已开票净额", key: "invoiceAmount", width: 20 },
    { header: "已回款额", key: "paymentAmount", width: 20 }
  ]);
  const cappedCustomers = capCustomerGroupsForExport(customers, maxRows);
  for (const c of cappedCustomers) {
    ws4.addRow({
      name: c.name,
      code: c.code,
      regionLabel: c.regionLabel,
      contractCount: c.contractCount,
      contractAmount: c.contractAmount,
      invoiceAmount: c.invoiceAmount,
      paymentAmount: c.paymentAmount
    });
  }
  const total4 = ws4.addRow({
    name: "合计",
    code: "",
    regionLabel: "",
    contractCount: data.flow.contract.count,
    contractAmount: data.flow.contract.amount,
    invoiceAmount: data.flow.invoice.amount,
    paymentAmount: data.flow.payment.amount
  });
  styleTotalRow(total4, [5, 6, 7]);
  for (let i = 2; i <= ws4.rowCount; i++) ws4.getRow(i).getCell(4).numFmt = "#,##0";
  for (const col of [5, 6, 7]) ws4.getColumn(col).numFmt = "#,##0.00";

  const ws5 = addSheet(wb, "客户画像", [
    { header: "维度", key: "dim", width: 14 },
    { header: "分类", key: "label", width: 18 },
    { header: "客户数", key: "count", width: 12 },
    { header: "占比(%)", key: "ratio", width: 12 }
  ]);
  const pushProfile = (dim: string, slices: StatsOverviewData["customerProfile"]["byScale"]) => {
    for (const s of slices) {
      const ratio = data.customerProfile.total > 0 ? roundMoney2((s.count / data.customerProfile.total) * 100) : 0;
      const row = ws5.addRow({ dim, label: s.label, count: s.count, ratio });
      row.getCell(3).numFmt = "#,##0";
      row.getCell(4).numFmt = "0.00";
    }
  };
  pushProfile("客户规模（时点）", data.customerProfile.byScale);
  pushProfile("客户类型（时点）", data.customerProfile.byType);

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
