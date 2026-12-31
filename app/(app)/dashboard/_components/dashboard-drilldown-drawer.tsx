"use client";

import { useState } from "react";
import Link from "next/link";
import { Drawer, Pagination, Skeleton, Tag, Tooltip, Typography } from "antd";
import useSWR from "swr";
import { businessIsoDate } from "@/lib/shared/business-date";
import { formatDateTime } from "@/lib/shared/format";
import { StatusTag } from "@/components/ui/status-tag";
import { EmptyState } from "@/components/ui/empty-state";
import { fetchApiData } from "@/lib/client/fetch-api";
import { useResponsive } from "@/lib/client/use-breakpoint";
import type { DashboardDrilldownResult, DashboardSummary } from "@/lib/types/dashboard";
import type { DashboardDrilldownItem } from "@/lib/types/dashboard";
import {
  DRILLDOWN_DATE_LABEL,
  DRILLDOWN_TITLE_LABEL,
  buildDrilldownUrl,
  formatExactMoney,
  formatPeriodKindLabel,
  formatPeriodRangeText,
  type DrilldownTarget
} from "./dashboard-view-model";
import styles from "./dashboard.module.css";

const PAGE_SIZE = 10;

type DrawerProps = {
  target: DrilldownTarget | null;
  period: DashboardSummary["period"] | null;
  onClose: () => void;
};

function DrilldownBody({ target, period }: { target: DrilldownTarget; period: DashboardSummary["period"] }) {
  const [page, setPage] = useState(1);
  const url = buildDrilldownUrl(target, period, page, PAGE_SIZE);
  const { data, error, isLoading, isValidating, mutate } = useSWR<DashboardDrilldownResult, Error>(
    url,
    fetchApiData,
    { keepPreviousData: true, revalidateOnFocus: false, shouldRetryOnError: false }
  );

  if (isLoading && !data) {
    return <Skeleton active paragraph={{ rows: 8 }} />;
  }
  if (error && !data) {
    return (
      <EmptyState
        error={{
          message: error.message,
          onRetry: () => {
            void mutate();
          }
        }}
        height={240}
      />
    );
  }
  if (!data) return null;

  return (
    <div data-testid="drilldown-body" data-total-count={data.totalCount} data-total-amount={data.totalAmount}>
      <div className={styles.drawerSummary}>
        <div>
          <div className={styles.drawerSummaryValue} data-testid="drilldown-total-amount">{formatExactMoney(data.totalAmount)}</div>
          <div className={styles.sectionSub} data-testid="drilldown-total-count">
            {data.amountLabel} · 共 {data.totalCount} 条（未分页合计）
          </div>
        </div>
        <Tag color="blue">与卡片同源汇总</Tag>
      </div>
      <div className={styles.drawerBasis}>
        {data.basisText}
        <br />
        数据范围：{data.scopeLabel}
        {data.range
          ? ` · 统计区间 ${formatPeriodRangeText(data.range)}`
          : ` · 时点数据（截至 ${formatDateTime(data.asOf)}）`}
      </div>
      {error ? (
        <div style={{ marginBottom: 8 }}>
          <Tag color="warning">刷新失败，当前展示上次成功结果</Tag>
        </div>
      ) : null}

      {data.items.length === 0 ? (
        <EmptyState empty height={200} title="该口径下暂无匹配明细" />
      ) : (
        <div className={styles.drawerList} style={{ opacity: isValidating ? 0.65 : 1 }} aria-busy={isValidating}>
          {data.items.map((item) => (
            <DrilldownRow key={item.id} item={item} type={target.type} />
          ))}
        </div>
      )}

      {data.totalCount > 0 ? (
        <div className={styles.drawerPager}>
          <span className={styles.sectionSub}>
            共 {data.totalCount} 条{isValidating ? " · 明细更新中…" : ""}
          </span>
          <Pagination
            size="small"
            current={page}
            pageSize={PAGE_SIZE}
            total={data.totalCount}
            showSizeChanger={false}
            hideOnSinglePage
            onChange={(next) => setPage(next)}
          />
        </div>
      ) : null}
    </div>
  );
}

function DrilldownRow({ item, type }: { item: DashboardDrilldownItem; type: DrilldownTarget["type"] }) {
  const isContractType = type === "contract-sign" || type === "active-contract"
    || type === "contract-overdue" || type === "contract-expiring" || type === "contract-uninvoiced";
  const showContractNo = Boolean(item.contractNo) && !isContractType;
  return (
    <Link href={item.href} className={styles.drawerItem} data-testid="drilldown-item" data-item-amount={item.amount}>
      <div className={styles.drawerItemHead}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className={styles.drawerItemTitle}>{item.title}</div>
          <div className={styles.drawerItemCode}>
            {item.code}
            {showContractNo ? ` · 合同 ${item.contractNo}` : ""}
          </div>
        </div>
        <Tooltip title={`计入汇总：${formatExactMoney(item.amount)}`}>
          <span className={styles.drawerItemAmount}>{formatExactMoney(item.amount)}</span>
        </Tooltip>
      </div>
      <div className={styles.drawerItemMeta}>
        {item.status && item.statusDomain ? <StatusTag status={item.status} domain={item.statusDomain} /> : null}
        {item.date ? (
          <span>
            {DRILLDOWN_DATE_LABEL[type]} {businessIsoDate(new Date(item.date))}
          </span>
        ) : null}
        {isContractType && item.customerName ? <span>客户：{item.customerName}</span> : null}
        {item.faceAmount !== null && type === "receivable" ? <span>票面 {formatExactMoney(item.faceAmount)}</span> : null}
        {item.daysOverdue !== null ? <span>{item.daysOverdue === 0 ? "到期当天" : `已逾期 ${item.daysOverdue} 天`}</span> : null}
        {item.daysUntilDue !== null ? <span>{item.daysUntilDue === 0 ? "今日到期" : `距到期 ${item.daysUntilDue} 天`}</span> : null}
        {item.invoicedAmount !== null ? <span>累计开票 {formatExactMoney(item.invoicedAmount)}</span> : null}
        {item.paidAmount !== null ? <span>累计回款 {formatExactMoney(item.paidAmount)}</span> : null}
      </div>
    </Link>
  );
}

export function DashboardDrilldownDrawer({ target, period, onClose }: DrawerProps) {
  const { isMobile } = useResponsive();
  const open = Boolean(target && period);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? "100%" : 680}
      destroyOnHidden
      title={target ? `${DRILLDOWN_TITLE_LABEL[target.type]}${period ? ` · ${formatPeriodKindLabel(period.preset)}` : ""}` : "同源明细核对"}
      styles={{ body: { padding: isMobile ? 12 : 20 } }}
    >
      {open && target && period ? (
        <DrawerInner key={`${target.type}:${target.bucket ?? ""}:${period.key}`} target={target} period={period} />
      ) : null}
    </Drawer>
  );
}

function DrawerInner({ target, period }: { target: DrilldownTarget; period: DashboardSummary["period"] }) {
  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 10 }}>
        抽屉合计与打开时屏幕展示的卡片数字使用同一筛选条件与服务端汇总；点击任意行进入对应单据详情。
      </Typography.Paragraph>
      <DrilldownBody target={target} period={period} />
    </div>
  );
}
