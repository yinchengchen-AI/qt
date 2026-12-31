"use client";

import { useState } from "react";
import Link from "next/link";
import { Card, Segmented, Tooltip, theme } from "antd";
import { RESOURCE } from "@/lib/shared/permissions";
import { EmptyState } from "@/components/ui/empty-state";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { DashboardSummary } from "@/lib/types/dashboard";
import {
  buildTopCustomerBarRows,
  canReadResource,
  formatDashboardMoney,
  formatExactMoney,
  formatPeriodShortLabel,
  type DashboardUserContext
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

type Props = {
  data: DashboardSummary;
  user: DashboardUserContext;
};

export function DashboardTopCustomers({ data, user }: Props) {
  const [metric, setMetric] = useState<"contract" | "payment">("contract");
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const canLink = canReadResource(user, RESOURCE.CUSTOMER);
  const rows = metric === "contract" ? data.topCustomers.byContract : data.topCustomers.byPayment;
  const barRows = buildTopCustomerBarRows(rows, metric);
  const barColor = metric === "contract" ? token.colorPrimary : token.colorSuccess;

  return (
    <Card
      size="small"
      className={`${styles.panel} ${styles.subGridLast}`}
      title={(
        <div>
          <div>Top 5 客户贡献</div>
          <div className={styles.sectionSub}>
            {formatPeriodShortLabel(data.period)} · {metric === "contract" ? "按区间新签合同额" : "按区间到账回款额"}
          </div>
        </div>
      )}
      extra={(
        <Segmented<"contract" | "payment">
          size="small"
          value={metric}
          onChange={setMetric}
          options={[
            { value: "contract", label: "按新签" },
            { value: "payment", label: "按回款" }
          ]}
        />
      )}
      styles={{ body: { padding: isMobile ? 12 : 16 } }}
      data-testid="top-customer-panel"
      data-metric={metric}
    >
      {barRows.length === 0 ? (
        <EmptyState
          empty
          height={230}
          title={metric === "contract" ? "当前区间暂无新签合同客户" : "当前区间暂无回款客户"}
          description="切换区间或排行指标查看其他口径"
        />
      ) : (
        <div className={styles.rankList}>
          {barRows.map(({ row, rank, value, widthPercent }) => {
            const m = formatDashboardMoney(value);
            const inner = (
              <>
                <div className={styles.rankTop}>
                  <div className={styles.rankLeft}>
                    <span className={`${styles.rankNum} ${rank <= 3 ? styles.rankNumTop : ""}`}>{rank}</span>
                    <span className={styles.rankName} title={row.name}>{row.name}</span>
                  </div>
                  <span className={styles.rankValue}>{m.text}{m.unit}</span>
                </div>
                <div className={styles.rankBarLine}>
                  <div className={styles.track} style={{ height: 5 }}>
                    <div className={styles.fill} style={{ width: `${widthPercent}%`, background: barColor }} />
                  </div>
                  <span className={styles.rankSub}>{row.code}{metric === "contract" ? ` · ${row.contractCount} 份` : ""}</span>
                </div>
              </>
            );
            return canLink ? (
              <Tooltip key={row.id} title={`${row.name} · 累计金额 ${formatExactMoney(value)}`} placement="topLeft">
                <Link href={`/customers/${row.id}`} className={styles.rankRow} data-testid="top-customer-rank" data-rank={rank}>
                  {inner}
                </Link>
              </Tooltip>
            ) : (
              <div key={row.id} className={styles.rankRow} title={`累计金额 ${formatExactMoney(value)}`} data-testid="top-customer-rank" data-rank={rank}>
                {inner}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
