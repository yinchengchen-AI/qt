"use client";

import type { ReactNode } from "react";
import { Card, Tag, Tooltip, theme } from "antd";
import {
  AuditOutlined,
  CalendarOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  FileTextOutlined,
  RightOutlined,
  WarningOutlined
} from "@ant-design/icons";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { DashboardActionItem, DashboardSummary } from "@/lib/types/dashboard";
import {
  canOpenDrilldown,
  formatDashboardMoney,
  formatExactMoney,
  type DashboardUserContext,
  type DrilldownTarget
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

type Props = {
  data: DashboardSummary;
  user: DashboardUserContext;
  onOpenDrilldown: (target: DrilldownTarget) => void;
};

const ACTION_ICON: Record<DashboardActionItem["key"], ReactNode> = {
  "overdue-receivable": <WarningOutlined />,
  "contract-overdue": <ClockCircleOutlined />,
  "invoice-pending-review": <AuditOutlined />,
  "contract-uninvoiced": <FileTextOutlined />,
  "contract-expiring": <CalendarOutlined />
};

export function DashboardActionCenter({ data, user, onOpenDrilldown }: Props) {
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const activeItems = data.actions.filter((item) => item.count > 0);
  const toneStyle = (severity: DashboardActionItem["severity"]) =>
    severity === "critical"
      ? { color: token.colorError, background: token.colorErrorBg }
      : severity === "warning"
        ? { color: token.colorWarningActive, background: token.colorWarningBg }
        : { color: token.colorPrimary, background: token.colorPrimaryBg };

  return (
    <Card
      size="small"
      className={`${styles.panel} ${styles.actionPanel}`}
      title={(
        <div>
          <div>风险与行动</div>
          <div className={styles.sectionSub}>时点存量 · 与上方区间无关</div>
        </div>
      )}
      extra={<Tag color={activeItems.length > 0 ? "orange" : "success"}>{activeItems.length > 0 ? `${activeItems.length} 类待处理` : "全部正常"}</Tag>}
      styles={{ body: { padding: isMobile ? "8px 12px 12px" : "8px 16px 12px" } }}
      data-testid="dashboard-action-panel"
    >
      {activeItems.length === 0 ? (
        <div className={styles.allClear}>
          <CheckCircleFilled style={{ fontSize: 32, color: token.colorSuccess }} />
          <strong style={{ color: "var(--dash-text)" }}>当前范围内暂无高优先级风险或待办</strong>
          <span style={{ fontSize: 12 }}>逾期应收、逾期未完结、待审申请与临期提醒均为 0</span>
        </div>
      ) : (
        <div className={styles.actionList}>
          {activeItems.map((item) => {
            const clickable = canOpenDrilldown(user, item.drilldownType);
            const amount = formatDashboardMoney(item.amount);
            const rowAttrs = {
              "data-testid": `action-${item.key}`,
              "data-count": item.count,
              "data-amount": item.amount,
              "aria-label": `${item.title}，${item.count} ${item.unit}，${item.hint}`
            };
            const inner = (
              <>
                <span className={styles.actionIcon} style={toneStyle(item.severity)}>{ACTION_ICON[item.key]}</span>
                <span className={styles.actionText}>
                  <span className={styles.actionTitle}>{item.title}</span>
                  <span className={styles.actionHint}>{item.hint}</span>
                </span>
                <span className={styles.actionRight}>
                  <Tooltip title={formatExactMoney(item.amount)}>
                    <div className={styles.actionAmount}>{amount.text}{amount.unit}</div>
                  </Tooltip>
                  <div className={styles.actionCount}>
                    {item.count} {item.unit}
                    {clickable ? <RightOutlined style={{ fontSize: 10, marginLeft: 4 }} /> : null}
                  </div>
                </span>
              </>
            );
            return clickable ? (
              <button
                key={item.key}
                type="button"
                className={styles.rowButton}
                onClick={() => onOpenDrilldown({ type: item.drilldownType, bucket: item.drilldownBucket })}
                {...rowAttrs}
              >
                {inner}
              </button>
            ) : (
              <div key={item.key} className={styles.rowButton} style={{ cursor: "default" }} {...rowAttrs}>
                {inner}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
