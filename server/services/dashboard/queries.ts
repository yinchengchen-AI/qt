export {
  contractSignWhere,
  invoiceIssuedWhere,
  paymentReceivedWhere,
  pendingReviewInvoiceWhere,
  activeContractScopeWhere,
  getStatsScopeMeta as getDashboardScopeMeta
} from "@/server/services/statistics/flow-queries";
export type { ResolvedInstantRange } from "@/server/services/statistics/flow-queries";
