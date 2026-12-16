
// 客户详情 → 打印页 HTML(浏览器"另存为 PDF"使用)
// 字段来源 = lib/types/entities.ts 的 Customer + 关联合同/项目/开票/回款
import { err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import {
  getCustomer,
  getCustomerOverview,
} from "@/server/services/customer";
import { prisma } from "@/server/db/prisma";
import { renderPrintHtml, type PrintDoc } from "@/server/services/export/print-html";
import { ALLOWED_DICTIONARY_CATEGORIES } from "@/lib/dictionary/categories";
import { CONTRACT_STATUS_MAP, INVOICE_STATUS_MAP, PAYMENT_STATUS_MAP } from "@/lib/shared/enum-maps";
import {
  pfAmount,
  pfDate,
  pfDateTime,
  pfPerson,
  pfText,
} from "@/lib/shared/print-format";
import { formatRegion } from "@/lib/shared/region";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.CUSTOMER, ACTION.EXPORT);
      const { id } = await params;
      const c = await getCustomer(user, id);
      const [dictItems, overview, owner] = await Promise.all([
        prisma.dictionary.findMany({
          where: {
            category: { in: [...ALLOWED_DICTIONARY_CATEGORIES] },
            isActive: true,
          },
          select: { category: true, code: true, label: true },
        }),
        getCustomerOverview(user, id),
        prisma.user.findUnique({
          where: { id: c.ownerUserId },
          select: { name: true, employeeNo: true },
        }),
      ]);

      const dict: Record<string, string> = {};
      for (const i of dictItems) dict[`${i.category}::${i.code}`] = i.label;
      const label = (cat: string, code?: string | null) =>
        code ? (dict[`${cat}::${code}`] ?? code) : "";

      const totals = overview.totals;
      const doc: PrintDoc = {
        title: `客户档案 - ${c.name}`,
        subtitle: `客户编号 ${c.code}`,
        meta: [
          { label: "客户编号:", value: c.code },
          { label: "客户负责人:", value: pfPerson(owner) },
        ],
        mainRows: [
          { label: "客户全称", value: c.name },
          { label: "简称", value: pfText(c.shortName) },
          {
            label: "统一社会信用代码",
            value: pfText(c.unifiedSocialCreditCode),
          },
          {
            label: "类型",
            value: pfText(label("CUSTOMER_TYPE", c.customerType)),
          },
          { label: "规模", value: pfText(label("CUSTOMER_SCALE", c.scale)) },
          {
            label: "行业",
            value: pfText(label("CUSTOMER_INDUSTRY", c.industry)),
          },
          {
            label: "客户来源",
            value: pfText(label("CUSTOMER_SOURCE", c.sourceChannel)),
          },
          {
            label: "联系人 / 职务",
            value: pfText(
              [c.contactName, c.contactTitle].filter(Boolean).join(" · "),
            ),
          },
          { label: "联系电话", value: pfText(c.contactPhone) },
          {
            label: "所在地区",
            value: pfText(formatRegion(c.province, c.city, c.district)),
          },
          { label: "详细地址", value: pfText(c.address) },
          { label: "创建时间", value: pfDateTime(c.createdAt) },
        ],
        summary: [
          {
            label: "合同数",
            value: String(totals.contractCount),
            tone: "primary",
          },
          {
            label: "合同总额",
            value: pfAmount(totals.contractTotal),
            tone: "primary",
          },
          {
            label: "已开票",
            value: pfAmount(totals.invoicedTotal),
            tone: "warning",
          },
          {
            label: "已回款",
            value: pfAmount(totals.paidTotal),
            tone: "success",
          },
        ],
        sections: [
          {
            title: "关联合同",
            columns: ["合同号", "标题", "签订日", "总额", "状态"],
            rows: overview.contracts.map((c2) => ({
              合同号: c2.contractNo,
              标题: c2.title,
              签订日: pfDate(c2.signDate),
              总额: pfAmount(c2.totalAmount),
              状态: CONTRACT_STATUS_MAP[c2.status] ?? c2.status,
            })),
            emptyText: "暂无关联合同",
          },
          {
            title: "开票记录",
            columns: ["发票号", "合同号", "开票日", "金额", "状态"],
            rows: overview.invoices.map((i) => ({
              发票号: i.invoiceNo ?? "未开",
              合同号: i.contractNo,
              开票日: pfDate(i.actualIssueDate),
              金额: pfAmount(i.amount),
              状态: INVOICE_STATUS_MAP[i.status] ?? i.status,
            })),
            emptyText: "暂无开票记录",
          },
          {
            title: "回款记录",
            columns: ["回单号", "合同号", "到账日", "金额", "状态"],
            rows: overview.payments.map((p) => ({
              回单号: p.paymentNo,
              合同号: p.contractNo,
              到账日: pfDate(p.receiveDate),
              金额: pfAmount(p.amount),
              状态: PAYMENT_STATUS_MAP[p.status] ?? p.status,
            })),
            emptyText: "暂无回款记录",
          },
        ],
      };
      return new Response(renderPrintHtml(doc), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    } catch (e) {
      return err(e);
    }
  });
}
