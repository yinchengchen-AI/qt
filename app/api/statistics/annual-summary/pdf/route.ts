import { err } from "@/server/http/api";
import { formatDateTime } from "@/lib/shared/format";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { renderPrintHtml, type PrintDoc } from "@/server/services/export/print-html";
import { pfAmount, pfDate } from "@/lib/shared/print-format";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import type {
  AnnualCustomerRow,
  AnnualOwnerRow,
  AnnualRegionRow
} from "@/lib/types/annual-summary";
import { annualSummaryQuerySchema } from "@/lib/validators/annual-summary";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";

type TableRow = Record<string, string | number>;
type MetricRow = { contractCount: number; contractAmount: number; invoiceAmount: number; paymentAmount: number };

function growth(value: number | null): string {
  return value === null ? "上年无有效基数" : `${value > 0 ? "+" : ""}${value}%`;
}

function total(rows: MetricRow[]): MetricRow {
  return rows.reduce((sum, row) => ({
    contractCount: sum.contractCount + row.contractCount,
    contractAmount: sum.contractAmount + row.contractAmount,
    invoiceAmount: sum.invoiceAmount + row.invoiceAmount,
    paymentAmount: sum.paymentAmount + row.paymentAmount
  }), { contractCount: 0, contractAmount: 0, invoiceAmount: 0, paymentAmount: 0 });
}

function topWithOther<T extends MetricRow>(rows: T[], count: number): { shown: T[]; other: MetricRow | null } {
  const shown = rows.slice(0, count);
  if (rows.length <= count) return { shown, other: null };
  return { shown, other: total(rows.slice(count)) };
}

function metricCells(row: MetricRow): TableRow {
  return {
    合同数: row.contractCount,
    合同额: pfAmount(row.contractAmount),
    已开票: pfAmount(row.invoiceAmount),
    已回款: pfAmount(row.paymentAmount)
  };
}

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.EXPORT);
      const parsed = annualSummaryQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      const year = parsed.year ?? new Date().getFullYear();
      const data = await getAnnualSummary(user, year);
      const team = data.team ? topWithOther(data.team, 10) : null;
      const regions = topWithOther(data.regions, 5);
      const customers = topWithOther(data.customers, 10);
      const agingCustomers = data.aging.customers.slice(0, 5);
      const agingOther = data.aging.customers.length > 5
        ? data.aging.customers.slice(5).reduce((sum, row) => ({
            totalReceivable: sum.totalReceivable + row.totalReceivable,
            over90Amount: sum.over90Amount + row.over90Amount,
            invoiceCount: sum.invoiceCount + row.invoiceCount
          }), { totalReceivable: 0, over90Amount: 0, invoiceCount: 0 })
        : null;

      const overviewRows = [
        { 指标: "合同额", 本年: pfAmount(data.overview.contractAmount), 上年: pfAmount(data.previousOverview.contractAmount), 同比: growth(data.yoy.contractAmount) },
        { 指标: "已开票额", 本年: pfAmount(data.overview.invoiceAmount), 上年: pfAmount(data.previousOverview.invoiceAmount), 同比: growth(data.yoy.invoiceAmount) },
        { 指标: "已回款额", 本年: pfAmount(data.overview.paymentAmount), 上年: pfAmount(data.previousOverview.paymentAmount), 同比: growth(data.yoy.paymentAmount) },
        { 指标: "合同数", 本年: data.overview.contractCount, 上年: data.previousOverview.contractCount, 同比: growth(data.yoy.contractCount) },
        { 指标: "新增客户", 本年: data.customerStats.newCount, 上年: data.customerStats.previousNewCount, 同比: growth(data.yoy.newCustomers) },
        { 指标: "开票率", 本年: `${data.overview.invoiceRate}%`, 上年: `${data.previousOverview.invoiceRate}%`, 同比: "—" },
        { 指标: "已回款/已开票", 本年: `${data.overview.paymentRate}%`, 上年: `${data.previousOverview.paymentRate}%`, 同比: "—" }
      ];
      const teamRows: TableRow[] = (team?.shown ?? []).map((row: AnnualOwnerRow) => ({
        负责人: row.name,
        工号: row.employeeNo ?? "—",
        ...metricCells(row)
      }));
      if (team?.other) teamRows.push({ 负责人: `其他/未纳入 Top10（${Math.max(0, (data.team?.length ?? 0) - 10)} 人）`, 工号: "—", ...metricCells(team.other) });
      if (data.team) teamRows.push({ 负责人: "完整合计", 工号: "—", ...metricCells(total(data.team)) });

      const regionRows: TableRow[] = regions.shown.map((row: AnnualRegionRow) => ({
        区域: row.name,
        客户数: row.customerCount,
        ...metricCells(row)
      }));
      if (regions.other) regionRows.push({ 区域: "其他/未纳入 Top5", 客户数: "—", ...metricCells(regions.other) });
      regionRows.push({ 区域: "完整合计", 客户数: data.regions.reduce((sum, row) => sum + row.customerCount, 0), ...metricCells(total(data.regions)) });

      const customerRows: TableRow[] = customers.shown.map((row: AnnualCustomerRow) => ({
        客户: row.name,
        编号: row.code ?? "—",
        ...metricCells(row)
      }));
      if (customers.other) customerRows.push({ 客户: "其他/未纳入 Top10", 编号: "—", ...metricCells(customers.other) });
      customerRows.push({ 客户: "完整合计", 编号: "—", ...metricCells(total(data.customers)) });

      const agingRows: TableRow[] = agingCustomers.map((row) => ({
        客户: row.name,
        逾期发票: row.invoiceCount,
        逾期应收: pfAmount(row.totalReceivable),
        "90+ 天": pfAmount(row.over90Amount)
      }));
      if (agingOther) agingRows.push({
        客户: "其他/未纳入 Top5",
        逾期发票: agingOther.invoiceCount,
        逾期应收: pfAmount(agingOther.totalReceivable),
        "90+ 天": pfAmount(agingOther.over90Amount)
      });

      const doc: PrintDoc = {
        title: `${year}年度业绩总结`,
        subtitle: data.scopeLabel,
        periodLabel: `${pfDate(data.range.from)} ~ ${pfDate(data.range.to)}`,
        orientation: "landscape",
        meta: [{ label: "生成时间", value: formatDateTime(data.generatedAt) }],
        mainRows: [
          { label: "统计范围", value: data.scopeLabel },
          { label: "统计周期", value: `${pfDate(data.range.from)} ~ ${pfDate(data.range.to)}` },
          { label: "成交客户", value: `${data.customerStats.activeCount} 家` },
          { label: "Top5 客户集中度", value: `${data.customerStats.top5Concentration}%` },
          { label: "新签 / 续签", value: `${data.contractStats.newCount} / ${data.contractStats.renewalCount} 份` },
          { label: "续签金额", value: pfAmount(data.contractStats.renewalAmount) }
        ],
        summary: [
          { label: "合同总额", value: pfAmount(data.overview.contractAmount), tone: "primary" },
          { label: "已开票额", value: pfAmount(data.overview.invoiceAmount), tone: "warning" },
          { label: "已回款额", value: pfAmount(data.overview.paymentAmount), tone: "success" },
          { label: "期末逾期应收", value: pfAmount(data.aging.totalReceivable), tone: "danger" }
        ],
        sections: [
          { title: "年度总览与同比", columns: ["指标", "本年", "上年", "同比"], rows: overviewRows },
          {
            title: "月度趋势",
            columns: ["月份", "合同额", "已开票", "已回款"],
            rows: data.series.map((row) => ({ 月份: row.month, 合同额: pfAmount(row.contractAmount), 已开票: pfAmount(row.invoiceAmount), 已回款: pfAmount(row.paymentAmount) }))
          },
          ...(data.team ? [{ title: "负责人业绩（Top10 + 调节行）", columns: ["负责人", "工号", "合同数", "合同额", "已开票", "已回款"], rows: teamRows }] : []),
          { title: "区域业绩（Top5 + 调节行）", columns: ["区域", "客户数", "合同数", "合同额", "已开票", "已回款"], rows: regionRows },
          { title: "客户贡献（Top10 + 调节行）", columns: ["客户", "编号", "合同数", "合同额", "已开票", "已回款"], rows: customerRows },
          {
            title: "服务类型",
            columns: ["服务类型", "合同数", "合同额"],
            rows: data.contractStats.byServiceType.map((row) => ({ 服务类型: row.label, 合同数: row.contractCount, 合同额: pfAmount(row.contractAmount) }))
          },
          { title: "期末逾期应收（Top5 + 调节行）", columns: ["客户", "逾期发票", "逾期应收", "90+ 天"], rows: agingRows },
          {
            title: "风险与数据质量",
            columns: ["指标", "数值"],
            rows: [
              { 指标: "90+ 天逾期", 数值: `${pfAmount(data.aging.over90Amount)}（${data.aging.over90Ratio}%）` },
              { 指标: "数据质量隔离", 数值: `${data.aging.dataQualityExcludedInvoiceCount} 张 / ${pfAmount(data.aging.dataQualityExcludedAmount)}` }
            ]
          }
        ],
        note: `${data.historicalNote} 期末应收按 due 口径并严格截止到 ${formatDateTime(data.range.to)}；汇总与 TopN 调节行可对账。`
      };
      return new Response(renderPrintHtml(doc), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
      });
    } catch (error) {
      return err(error);
    }
  });
}
