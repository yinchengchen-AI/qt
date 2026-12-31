"use client";
import { DrilldownDrawer, type DrilldownDrawerProps } from "@/components/statistics/drilldown-drawer";

export function DashboardDrilldownDrawer(props: Omit<DrilldownDrawerProps, "endpoint">) {
  return <DrilldownDrawer {...props} endpoint="/api/dashboard/drilldown" />;
}
