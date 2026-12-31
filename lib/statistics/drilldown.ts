import { ACTION, hasPermissionInList, RESOURCE, type Action, type Permission, type Resource } from "@/lib/shared/permissions";
import type { DashboardDrilldownType, DashboardReceivableDrilldownBucket, DashboardSummary } from "@/lib/types/dashboard";

export type StatsUserContext = {
  id: string;
  employeeNo: string;
  name: string;
  roleCode: string;
  permissions: { resource: Resource; actions: Action[] }[];
};

export type DrilldownTarget = {
  type: DashboardDrilldownType;
  bucket?: DashboardReceivableDrilldownBucket;
  customerId?: string;
  district?: string | null;
  town?: string | null;
};

export const DRILLDOWN_DATE_LABEL: Record<DashboardDrilldownType, string> = {
  "contract-sign": "签订日",
  "invoice-issued": "开票日",
  "payment-received": "到账日",
  "active-contract": "到期日",
  "receivable": "到期基准日",
  "invoice-pending-review": "申请日期",
  "contract-overdue": "到期日",
  "contract-expiring": "到期日",
  "contract-uninvoiced": "生效日"
};

export const DRILLDOWN_TITLE_LABEL: Record<DashboardDrilldownType, string> = {
  "contract-sign": "新签合同明细",
  "invoice-issued": "开票净额明细",
  "payment-received": "回款到账明细",
  "active-contract": "生效中合同履约明细",
  "receivable": "应收明细",
  "invoice-pending-review": "待财务审核申请明细",
  "contract-overdue": "逾期未完结合同明细",
  "contract-expiring": "7 天内到期合同明细",
  "contract-uninvoiced": "超期未有效开票合同明细"
};

const DRILLDOWN_RESOURCE: Record<DashboardDrilldownType, Resource> = {
  "contract-sign": RESOURCE.CONTRACT,
  "invoice-issued": RESOURCE.INVOICE,
  "payment-received": RESOURCE.PAYMENT,
  "active-contract": RESOURCE.CONTRACT,
  "receivable": RESOURCE.INVOICE,
  "invoice-pending-review": RESOURCE.INVOICE,
  "contract-overdue": RESOURCE.CONTRACT,
  "contract-expiring": RESOURCE.CONTRACT,
  "contract-uninvoiced": RESOURCE.CONTRACT
};

export function canReadResource(user: Pick<StatsUserContext, "permissions">, resource: Resource): boolean {
  return hasPermissionInList(user.permissions as Permission[], resource, ACTION.READ);
}

export function canExportStatistics(user: Pick<StatsUserContext, "permissions">): boolean {
  return hasPermissionInList(user.permissions as Permission[], RESOURCE.STATISTICS, ACTION.EXPORT);
}

export function canOpenDrilldown(user: Pick<StatsUserContext, "permissions">, type: DashboardDrilldownType): boolean {
  return canReadResource(user, DRILLDOWN_RESOURCE[type]) && canReadResource(user, RESOURCE.STATISTICS);
}

export function buildDrilldownUrl(
  target: DrilldownTarget,
  period: DashboardSummary["period"],
  page: number,
  pageSize: number,
  endpoint = "/api/dashboard/drilldown"
): string {
  const qs = new URLSearchParams({ type: target.type, page: String(page), pageSize: String(pageSize) });
  if (target.type === "receivable") qs.set("bucket", target.bucket ?? "all");
  const rangeDependent = target.type === "contract-sign" || target.type === "invoice-issued" || target.type === "payment-received";
  if (rangeDependent) {
    if (period.preset === "custom") {
      qs.set("from", period.from);
      qs.set("to", period.to);
    } else {
      qs.set("range", period.preset);
    }
    if (target.customerId) {
      qs.set("customerId", target.customerId);
    } else if (target.district !== undefined || target.town !== undefined) {
      qs.set("district", target.district ?? "");
      qs.set("town", target.town ?? "");
    }
  }
  return `${endpoint}?${qs.toString()}`;
}
