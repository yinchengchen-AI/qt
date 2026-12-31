import { Prisma } from "@prisma/client";
import { requirePermission } from "@/server/auth/permissions";
import { ACTION, RESOURCE, type Resource } from "@/lib/shared/permissions";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import {
  DASHBOARD_DRILLDOWN_TYPES,
  DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS,
  type DashboardDrilldownItem,
  type DashboardDrilldownResult,
  type DashboardDrilldownType,
  type DashboardReceivableDrilldownBucket
} from "@/lib/types/dashboard";
import { roundMoney2 } from "@/server/services/statistics/receivable-position";
import { getReceivablePositionDetail, type ReceivablePositionEntry } from "@/server/services/statistics";
import { resolveDashboardPeriod, type DashboardRangeInput } from "./range";
import {
  contractSignWhere,
  getDashboardScopeMeta,
  invoiceIssuedWhere,
  paymentReceivedWhere,
  pendingReviewInvoiceWhere,
  type ResolvedInstantRange
} from "./queries";
import { filterContractActionRows, type ContractActionCategory } from "./actions";
import { loadActiveContractContext, sumContextDecimal, type ActiveContractContextRow } from "./active-contracts";
import { customerRegionFilter, normalizeRegionPart } from "@/server/services/statistics/flow-queries";

export type DashboardDrilldownInput = DashboardRangeInput & {
  type: DashboardDrilldownType;
  bucket?: DashboardReceivableDrilldownBucket;
  customerId?: string;
  district?: string;
  town?: string;
  page?: number;
  pageSize?: number;
};

const META: Record<DashboardDrilldownType, { title: string; amountLabel: string; basisText: string; resource: Resource }> = {
  "contract-sign": {
    title: "新签合同明细",
    amountLabel: "合同总额",
    basisText: "签订日期在所选区间内；状态为生效中/已完结；不含草稿与迁移零元占位合同。",
    resource: RESOURCE.CONTRACT
  },
  "invoice-issued": {
    title: "开票净额明细",
    amountLabel: "开票净额",
    basisText: "实际开票日期在所选区间内；含已开票与红冲净额抵减（负数红冲票按负额计入）。",
    resource: RESOURCE.INVOICE
  },
  "payment-received": {
    title: "回款到账明细",
    amountLabel: "回款金额",
    basisText: "到账日期在所选区间内；仅含已确认与已对账回款。",
    resource: RESOURCE.PAYMENT
  },
  "active-contract": {
    title: "生效中合同履约明细",
    amountLabel: "合同总额",
    basisText: "当前生效中且非迁移零元的合同；行内同时展示该合同累计已开票净额与累计回款（含合同预收款）。",
    resource: RESOURCE.CONTRACT
  },
  "receivable": {
    title: "应收明细",
    amountLabel: "未收余额",
    basisText: "已开票（ISSUED）且单票未收 > ¥0.01；按到期日（空则回退开票日）分类；不含未挂发票的预收款。",
    resource: RESOURCE.INVOICE
  },
  "invoice-pending-review": {
    title: "待财务审核申请明细",
    amountLabel: "申请金额",
    basisText: "当前状态为待财务审核（PENDING_FINANCE）的申请存量；金额为申请金额，不代表已开票额。",
    resource: RESOURCE.INVOICE
  },
  "contract-overdue": {
    title: "逾期未完结合同明细",
    amountLabel: "合同总额",
    basisText: "生效中且已过到期日（endDate < 当前时刻）；不含已续签源合同与迁移零元占位合同。",
    resource: RESOURCE.CONTRACT
  },
  "contract-expiring": {
    title: "7 天内到期合同明细",
    amountLabel: "合同总额",
    basisText: "生效中且到期日在未来 7 天内；不含已续签源合同与迁移零元占位合同。",
    resource: RESOURCE.CONTRACT
  },
  "contract-uninvoiced": {
    title: "超期未有效开票合同明细",
    amountLabel: "合同总额",
    basisText: "生效满配置天数且累计已开票净额 ≤ ¥0.01 的生效中合同；与其他合同待办互斥归类。",
    resource: RESOURCE.CONTRACT
  }
};

const RECEIVABLE_BUCKET_LABEL: Record<DashboardReceivableDrilldownBucket, string> = {
  "all": "全部未收",
  "overdue": "全部逾期",
  "not-due": "未到期",
  "dq": "异常隔离",
  "0-30": "逾期 0–30 天",
  "31-60": "逾期 31–60 天",
  "61-90": "逾期 61–90 天",
  "90+": "逾期 90+ 天"
};

function makeItem(
  partial: Pick<DashboardDrilldownItem, "id" | "href" | "code" | "title" | "amount"> & Partial<DashboardDrilldownItem>
): DashboardDrilldownItem {
  return {
    customerName: null,
    contractNo: null,
    faceAmount: null,
    date: null,
    status: null,
    statusDomain: null,
    daysOverdue: null,
    daysUntilDue: null,
    invoicedAmount: null,
    paidAmount: null,
    ...partial
  };
}

function pageSlice<T>(rows: readonly T[], page: number, pageSize: number): T[] {
  const start = (page - 1) * pageSize;
  return rows.slice(start, start + pageSize);
}

function sumEntryRemaining(rows: readonly ReceivablePositionEntry[]): number {
  return roundMoney2(rows.reduce((sum, r) => sum.plus(r.remaining), new Prisma.Decimal(0)));
}

function matchReceivableBucket(entry: ReceivablePositionEntry, bucket: DashboardReceivableDrilldownBucket): boolean {
  const cls = entry.cls;
  if (bucket === "all") return true;
  if (bucket === "overdue") return cls.kind === "overdue";
  if (bucket === "not-due") return cls.kind === "not-due";
  if (bucket === "dq") return cls.kind === "dq";
  return cls.kind === "overdue" && cls.bucket === bucket;
}

export async function getDashboardDrilldown(
  user: SessionUser,
  input: DashboardDrilldownInput,
  now: Date = new Date()
): Promise<DashboardDrilldownResult> {
  if (!DASHBOARD_DRILLDOWN_TYPES.includes(input.type)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "无效的钻取类型", 400);
  }
  if (input.bucket !== undefined && input.type !== "receivable") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "bucket 参数仅用于应收钻取", 400);
  }
  if (input.bucket !== undefined && !DASHBOARD_RECEIVABLE_DRILLDOWN_BUCKETS.includes(input.bucket)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "无效的应收桶筛选", 400);
  }
  const flowFilterAllowed = input.type === "contract-sign" || input.type === "invoice-issued" || input.type === "payment-received";
  if (!flowFilterAllowed && (input.customerId !== undefined || input.district !== undefined || input.town !== undefined)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "客户/区域筛选仅用于区间合同、开票、回款钻取", 400);
  }
  if (input.customerId !== undefined && (input.district !== undefined || input.town !== undefined)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "customerId 与区域筛选不能同时使用", 400);
  }

  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const meta = { ...META[input.type] };
  requirePermission(user.roleCode, meta.resource, ACTION.READ);

  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.min(50, Math.max(1, Math.trunc(input.pageSize ?? 10)));
  const resolved = resolveDashboardPeriod(input, now);
  const range: ResolvedInstantRange = { from: resolved.from, to: resolved.to };
  const isRangeType = input.type === "contract-sign" || input.type === "invoice-issued" || input.type === "payment-received";
  const rangeIso = isRangeType ? { from: resolved.from.toISOString(), to: resolved.to.toISOString() } : null;
  const scopeLabel = getDashboardScopeMeta(user).scopeLabel;
  const asOf = now.toISOString();
  const bucket = input.type === "receivable" ? (input.bucket ?? "all") : null;

  const base = {
    type: input.type,
    bucket,
    scopeLabel,
    range: rangeIso,
    asOf,
    page,
    pageSize
  };

  let filterCustomerIds: string[] | null = null;
  if (input.customerId) {
    const c = await prisma.customer.findUnique({ where: { id: input.customerId }, select: { name: true } });
    const name = c?.name ?? input.customerId;
    meta.title = `${meta.title}（${name}）`;
    meta.basisText = `${meta.basisText} 限定客户：${name}。`;
  } else if (input.district !== undefined || input.town !== undefined) {
    const regionRows = await prisma.customer.findMany({
      where: customerRegionFilter(input.district ?? "", input.town ?? ""),
      select: { id: true }
    });
    filterCustomerIds = regionRows.map((r) => r.id);
    const dLabel = normalizeRegionPart(input.district) ?? "未填区县";
    const tLabel = normalizeRegionPart(input.town) ?? "未填镇街";
    meta.title = `${meta.title}（${dLabel} ${tLabel}）`;
    meta.basisText = `${meta.basisText} 限定客户区域：${dLabel} / ${tLabel}。`;
  }
  const withCustomerFilter = <W extends object>(where: W): W => {
    if (input.customerId) return { ...where, customerId: input.customerId } as W;
    if (filterCustomerIds) return { ...where, customerId: { in: filterCustomerIds } } as W;
    return where;
  };

  if (input.type === "contract-sign") {
    const where = withCustomerFilter(contractSignWhere(user, range));
    const [agg, rows] = await Promise.all([
      prisma.contract.aggregate({ where, _sum: { totalAmount: true }, _count: { _all: true } }),
      prisma.contract.findMany({
        where,
        orderBy: [{ signDate: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, contractNo: true, title: true, customerName: true, totalAmount: true, signDate: true, status: true }
      })
    ]);
    return {
      ...base,
      title: meta.title,
      basisText: meta.basisText,
      amountLabel: meta.amountLabel,
      totalCount: agg._count._all,
      totalAmount: roundMoney2(agg._sum.totalAmount ?? 0),
      items: rows.map((r) => makeItem({
        id: r.id,
        href: `/contracts/${r.id}`,
        code: r.contractNo,
        title: r.title,
        customerName: r.customerName,
        contractNo: r.contractNo,
        amount: roundMoney2(r.totalAmount),
        date: r.signDate.toISOString(),
        status: r.status,
        statusDomain: "contract"
      }))
    };
  }

  if (input.type === "invoice-issued" || input.type === "invoice-pending-review") {
    const baseWhere = input.type === "invoice-issued" ? invoiceIssuedWhere(user, range) : pendingReviewInvoiceWhere(user);
    const where = input.type === "invoice-issued" ? withCustomerFilter(baseWhere) : baseWhere;
    const [agg, rows] = await Promise.all([
      prisma.invoice.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
      prisma.invoice.findMany({
        where,
        orderBy: [{ actualIssueDate: "desc" }, { applyDate: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          invoiceNo: true,
          applicationNo: true,
          customerName: true,
          amount: true,
          actualIssueDate: true,
          applyDate: true,
          status: true,
          contract: { select: { contractNo: true } }
        }
      })
    ]);
    return {
      ...base,
      title: meta.title,
      basisText: meta.basisText,
      amountLabel: meta.amountLabel,
      totalCount: agg._count._all,
      totalAmount: roundMoney2(agg._sum.amount ?? 0),
      items: rows.map((r) => makeItem({
        id: r.id,
        href: `/invoices/${r.id}`,
        code: r.invoiceNo ?? r.applicationNo,
        title: r.customerName,
        customerName: r.customerName,
        contractNo: r.contract?.contractNo ?? null,
        amount: roundMoney2(r.amount),
        faceAmount: roundMoney2(r.amount),
        date: (r.actualIssueDate ?? r.applyDate).toISOString(),
        status: r.status,
        statusDomain: "invoice"
      }))
    };
  }

  if (input.type === "payment-received") {
    const where = withCustomerFilter(paymentReceivedWhere(user, range));
    const [agg, rows] = await Promise.all([
      prisma.payment.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
      prisma.payment.findMany({
        where,
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          paymentNo: true,
          customer: { select: { name: true } },
          amount: true,
          receivedAt: true,
          status: true,
          contract: { select: { contractNo: true } }
        }
      })
    ]);
    return {
      ...base,
      title: meta.title,
      basisText: meta.basisText,
      amountLabel: meta.amountLabel,
      totalCount: agg._count._all,
      totalAmount: roundMoney2(agg._sum.amount ?? 0),
      items: rows.map((r) => makeItem({
        id: r.id,
        href: `/payments/${r.id}`,
        code: r.paymentNo,
        title: r.customer.name,
        customerName: r.customer.name,
        contractNo: r.contract.contractNo,
        amount: roundMoney2(r.amount),
        date: r.receivedAt.toISOString(),
        status: r.status,
        statusDomain: "payment"
      }))
    };
  }

  if (input.type === "receivable") {
    const rb = input.bucket ?? "all";
    const receivableAsOf = range.to;
    const { entries } = await getReceivablePositionDetail(user, receivableAsOf);
    const filtered = entries
      .filter((e) => matchReceivableBucket(e, rb))
      .sort((a, b) => b.remaining - a.remaining || a.invoiceId.localeCompare(b.invoiceId));
    return {
      ...base,
      asOf: receivableAsOf.toISOString(),
      bucket: rb,
      title: `应收明细（${RECEIVABLE_BUCKET_LABEL[rb]}）`,
      basisText: meta.basisText,
      amountLabel: meta.amountLabel,
      totalCount: filtered.length,
      totalAmount: sumEntryRemaining(filtered),
      items: pageSlice(filtered, page, pageSize).map((e) => makeItem({
        id: e.invoiceId,
        href: `/invoices/${e.invoiceId}`,
        code: e.invoiceNo,
        title: e.customerName,
        customerName: e.customerName,
        contractNo: e.contractNo,
        amount: e.remaining,
        faceAmount: e.invoiceAmount,
        date: (e.dueDate ?? e.actualIssueDate)?.toISOString() ?? null,
        status: e.status,
        statusDomain: "invoice",
        daysOverdue: e.cls.kind === "overdue" ? e.cls.daysOverdue : null,
        daysUntilDue: e.cls.kind === "not-due" ? e.cls.daysUntilDue : null
      }))
    };
  }

  const ctx = await loadActiveContractContext(user);
  const isActive = input.type === "active-contract";
  const rows = isActive
    ? ctx.rows
    : filterContractActionRows(
        ctx.rows,
        input.type as ContractActionCategory,
        ctx.renewedSourceIds,
        ctx.noInvoiceDays,
        now
      );
  const noInvoiceBasis = input.type === "contract-uninvoiced"
    ? `生效满 ${ctx.noInvoiceDays} 天且累计已开票净额 ≤ ¥0.01 的生效中合同；与其他合同待办互斥归类。`
    : meta.basisText;

  return {
    ...base,
    title: meta.title,
    basisText: noInvoiceBasis,
    amountLabel: meta.amountLabel,
    totalCount: rows.length,
    totalAmount: sumContextDecimal(rows, (r) => r.totalAmount),
    items: pageSlice(rows, page, pageSize).map((r: ActiveContractContextRow) => makeItem({
      id: r.id,
      href: `/contracts/${r.id}`,
      code: r.contractNo,
      title: r.title,
      customerName: r.customerName,
      contractNo: r.contractNo,
      amount: roundMoney2(r.totalAmount),
      date: input.type === "contract-uninvoiced" ? r.startDate.toISOString() : (r.endDate ?? r.startDate).toISOString(),
      status: "ACTIVE",
      statusDomain: "contract",
      invoicedAmount: isActive ? roundMoney2(r.invoicedAmount) : null,
      paidAmount: isActive ? roundMoney2(r.paidAmount) : null
    }))
  };
}
