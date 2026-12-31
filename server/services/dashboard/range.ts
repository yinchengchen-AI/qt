import { resolveStatsPeriod, type StatsRangeInput, type ResolvedStatsPeriod } from "@/server/services/statistics/period";

export type DashboardRangeInput = StatsRangeInput;
export type ResolvedDashboardPeriod = ResolvedStatsPeriod;
export const resolveDashboardPeriod = resolveStatsPeriod;
