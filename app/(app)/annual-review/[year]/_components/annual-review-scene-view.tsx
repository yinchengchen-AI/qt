"use client";

import Link from "next/link";
import { ArrowRightOutlined, FileTextOutlined, ReloadOutlined } from "@ant-design/icons";
import type { AnnualReviewData } from "@/lib/types/annual-review";
import type { AnnualReviewSceneMeta } from "@/lib/annual-review/scenes";
import { easeOutCubic } from "@/lib/annual-review/animation";
import { formatAmountParts, formatShare, formatWanCompact } from "@/lib/annual-review/format";
import { formatCurrency } from "@/lib/shared/format";
import {
  AmountKpiCard,
  AnimatedBars,
  DonutRing,
  MonthlyComboChart,
  STORY_COLORS,
  YoyBadge
} from "./annual-review-visuals";
import styles from "./annual-review.module.css";

type Props = {
  data: AnnualReviewData;
  scene: AnnualReviewSceneMeta;
  t: number;
  barMode: "contractAmount" | "invoiceAmount";
  onBarModeChange: (mode: "contractAmount" | "invoiceAmount") => void;
  onReplay: () => void;
};

const CONFETTI_COLORS = ["#e5b85c", "#f3d28a", "#4096ff", "#3dbe7a", "#f0a35e"];
const CONFETTI_PIECES = Array.from({ length: 26 }, (_, index) => ({
  id: index,
  left: `${(index * 37) % 100}%`,
  delay: `${((index % 7) * 0.13).toFixed(2)}s`,
  color: CONFETTI_COLORS[index % CONFETTI_COLORS.length]!
}));

export function AnnualReviewSceneView({ data, scene, t, barMode, onBarModeChange, onReplay }: Props) {
  const eased = easeOutCubic(t);
  const renderBody = () => {
    switch (scene.key) {
      case "intro":
        return (
          <div className={styles.heroFrame}>
            <div className={styles.heroEyebrow}>{data.companyName} · 年度经营回顾</div>
            <div className={styles.heroYear}>{data.year}</div>
            <div className={styles.heroSub}>{data.viewer.name}，这一年我们一起走过</div>
            <div className={styles.chipRow}>
              <span className={styles.chip}>{data.year}.01.01 — {data.year}.12.31</span>
              <span className={styles.chip}>全公司业绩口径</span>
              <span className={styles.chip}>东八区自然年</span>
            </div>
          </div>
        );
      case "overview":
        return (
          <>
            <div className={styles.kpiGrid}>
              <AmountKpiCard
                label="合同签约额"
                amount={data.kpis.contractAmount}
                countText={`${data.kpis.contractCount} 份有效合同`}
                yoy={data.kpis.contractYoy}
                accent={STORY_COLORS.gold}
                t={t}
              />
              <AmountKpiCard
                label="开票净额"
                amount={data.kpis.invoiceAmount}
                countText={`${data.kpis.invoiceCount} 条有效开票记录（含红冲抵减）`}
                yoy={data.kpis.invoiceYoy}
                accent={STORY_COLORS.blue}
                t={t}
              />
              <AmountKpiCard
                label="实收金额"
                amount={data.kpis.paymentAmount}
                countText={`${data.kpis.paymentCount} 笔确认/对账实收`}
                yoy={data.kpis.paymentYoy}
                accent={STORY_COLORS.teal}
                t={t}
              />
            </div>
            <div className={styles.statStrip}>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>合同份数同比</span>
                <span className={styles.statLineValue}>
                  {data.kpis.contractCountYoy === null
                    ? "上年无有效基数"
                    : `${data.kpis.contractCountYoy > 0 ? "+" : ""}${data.kpis.contractCountYoy}%`}
                </span>
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>服务类型结构</span>
                <span className={styles.statLineValue}>{data.serviceTypes.length} 个展示分类</span>
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>时间口径</span>
                <span className={styles.statLineValue}>完整自然年</span>
              </div>
            </div>
            <p className={styles.note}>{data.notes.paymentNote}</p>
          </>
        );
      case "monthly": {
        const isContractMode = barMode === "contractAmount";
        const peakLabel = isContractMode ? data.highlights.peakContractMonth : data.highlights.peakInvoiceMonth;
        const highlightMonth = isContractMode
          ? data.highlights.peakContractMonth?.month ?? null
          : data.highlights.peakInvoiceMonth?.month ?? null;
        return (
          <>
            <div className={styles.toolbarRow}>
              <div className={styles.segmentGroup} role="group" aria-label="切换柱状指标">
                <button
                  type="button"
                  className={`${styles.segmentBtn} ${isContractMode ? styles.segmentBtnActive : ""}`}
                  aria-pressed={isContractMode}
                  onClick={() => onBarModeChange("contractAmount")}
                >
                  合同额
                </button>
                <button
                  type="button"
                  className={`${styles.segmentBtn} ${!isContractMode ? styles.segmentBtnActive : ""}`}
                  aria-pressed={!isContractMode}
                  onClick={() => onBarModeChange("invoiceAmount")}
                >
                  开票净额
                </button>
              </div>
            </div>
            <MonthlyComboChart
              series={data.series}
              barField={barMode}
              barLabel={isContractMode ? "合同签约额" : "开票净额"}
              highlightMonth={highlightMonth}
              t={t}
            />
            <div className={styles.statStrip}>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>{isContractMode ? "合同额峰值月" : "开票峰值月"}</span>
                <span className={styles.statLineValue}>{peakLabel ? formatWanCompact(peakLabel.amount) : "暂无峰值"}</span>
                {peakLabel ? <span className={styles.statLineSub}>{peakLabel.month}</span> : null}
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>实收峰值月</span>
                <span className={styles.statLineValue}>
                  {data.highlights.peakPaymentMonth ? formatWanCompact(data.highlights.peakPaymentMonth.amount) : "暂无峰值"}
                </span>
                {data.highlights.peakPaymentMonth ? <span className={styles.statLineSub}>{data.highlights.peakPaymentMonth.month}</span> : null}
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>单日签约峰值</span>
                <span className={styles.statLineValue}>{data.highlights.peakSignDay ? formatWanCompact(data.highlights.peakSignDay.amount) : "暂无峰值"}</span>
                {data.highlights.peakSignDay ? <span className={styles.statLineSub}>{data.highlights.peakSignDay.date}</span> : null}
              </div>
            </div>
          </>
        );
      }
      case "customers":
        return (
          <>
            <div className={styles.splitGrid}>
              <DonutRing
                segments={[
                  { key: "first", label: "首签客户", value: data.customers.firstSignCount, color: STORY_COLORS.gold },
                  { key: "existing", label: "存量成交", value: data.customers.existingCount, color: STORY_COLORS.blue }
                ]}
                centerValue={String(Math.round(data.customers.activeCount * eased))}
                centerLabel="年度成交客户（家）"
                t={t}
              />
              <div>
                <div className={styles.figureBlock} style={{ borderTop: "1px solid rgba(255,255,255,0.09)" }}>
                  <div className={styles.figureLabel}>首签客户（历史首次有效签约）</div>
                  <div className={styles.figureNumberRow}>
                    <span className={styles.figureNumber}>{Math.round(data.customers.firstSignCount * eased)}</span>
                    <span className={styles.figureUnit}>家</span>
                    <YoyBadge value={data.customers.firstSignYoy} />
                  </div>
                  <div className={styles.figureDesc}>上年同口径首签客户 {data.customers.previousFirstSignCount} 家</div>
                </div>
                <div className={styles.figureBlock}>
                  <div className={styles.figureLabel}>存量成交客户（老客持续同行）</div>
                  <div className={styles.figureNumberRow}>
                    <span className={styles.figureNumber}>{Math.round(data.customers.existingCount * eased)}</span>
                    <span className={styles.figureUnit}>家</span>
                  </div>
                  <div className={styles.figureDesc}>{data.year} 年前已有有效合同，并在当年再次签约的客户</div>
                </div>
                <div className={styles.equation}>
                  <span>{data.customers.firstSignCount} 首签</span>
                  <span>+</span>
                  <span>{data.customers.existingCount} 存量</span>
                  <span>=</span>
                  <span>{data.customers.activeCount} 成交</span>
                </div>
              </div>
            </div>
            <p className={styles.note}>{data.notes.newCustomerNote}</p>
          </>
        );
      case "services": {
        const topService = data.serviceTypes[0];
        return (
          <>
            <div className={styles.splitGrid} style={{ marginBottom: 20 }}>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>主力服务类型</span>
                <span className={styles.statLineValue}>{topService ? topService.label : "暂无数据"}</span>
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>主力业务合同额占比</span>
                <span className={styles.statLineValue}>{topService ? formatShare(topService.share) : "—"}</span>
              </div>
            </div>
            <AnimatedBars
              t={t}
              scaleToMax={false}
              items={data.serviceTypes.map((item) => ({
                key: item.label,
                label: item.label,
                valueText: `${formatWanCompact(item.contractAmount)} · ${item.contractCount} 份 · ${formatShare(item.share)}`,
                share: item.share
              }))}
            />
            <p className={styles.note}>条形长度表示该项合同额占全年合同额的比例；按服务类型字典中文名称合并统计，尾项合并为“其余类型合计”。</p>
          </>
        );
      }
      case "regions":
        return (
          <div className={styles.splitGrid}>
            <DonutRing
              segments={[
                { key: "top2", label: "前二区域", value: data.regionSummary.top2Share, color: STORY_COLORS.gold },
                { key: "rest", label: "其他区域", value: Math.max(0, Number((100 - data.regionSummary.top2Share).toFixed(2))), color: STORY_COLORS.blue }
              ]}
              centerValue={formatShare(Math.round(data.regionSummary.top2Share * eased * 100) / 100)}
              centerLabel="前二区域合同额占比"
              t={t}
            />
            <div>
              <div className={styles.statStrip} style={{ marginTop: 0, marginBottom: 18 }}>
                <div className={styles.statLine}>
                  <span className={styles.statLineLabel}>覆盖城市（已填）</span>
                  <span className={styles.statLineValue}>{data.regionSummary.cityCount} 个</span>
                </div>
                <div className={styles.statLine}>
                  <span className={styles.statLineLabel}>覆盖区县（已填）</span>
                  <span className={styles.statLineValue}>{data.regionSummary.districtCount} 个</span>
                </div>
                <div className={styles.statLine}>
                  <span className={styles.statLineLabel}>成交客户</span>
                  <span className={styles.statLineValue}>{data.customers.activeCount} 家</span>
                </div>
              </div>
              <AnimatedBars
                t={t}
                scaleToMax={false}
                items={data.regions.map((item) => ({
                  key: item.district,
                  label: item.district,
                  valueText: `${formatWanCompact(item.contractAmount)} · ${item.contractCount} 份`,
                  share: item.share
                }))}
              />
            </div>
          </div>
        );
      case "teams":
        return (
          <>
            <div className={styles.statStrip} style={{ marginTop: 0, marginBottom: 22 }}>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>参与签约负责人</span>
                <span className={styles.statLineValue}>{data.teams.ownerCount} 人</span>
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>Top5 负责人贡献占比</span>
                <span className={styles.statLineValue}>{formatShare(data.teams.top5Share)}</span>
              </div>
              <div className={styles.statLine}>
                <span className={styles.statLineLabel}>人均签约合同额</span>
                <span className={styles.statLineValue}>
                  {formatWanCompact(data.teams.ownerCount > 0 ? data.kpis.contractAmount / data.teams.ownerCount : 0)}
                </span>
              </div>
            </div>
            {data.teams.topOwners ? (
              <AnimatedBars
                t={t}
                showRank
                items={data.teams.topOwners.map((row, index) => ({
                  key: `${row.name}-${index}`,
                  label: row.name,
                  valueText: `${formatWanCompact(row.contractAmount)} · ${row.contractCount} 份 · ${formatShare(row.share)}`,
                  share: row.share
                }))}
              />
            ) : (
              <div className={styles.twoColGrid}>
                <div className={styles.figureBlock}>
                  <div className={styles.figureLabel}>户均合同额</div>
                  <div className={styles.figureNumberRow}>
                    <span className={styles.figureNumber}>{formatAmountParts(data.customers.avgContractAmountPerCustomer * eased).value}</span>
                    <span className={styles.figureUnit}>{formatAmountParts(data.customers.avgContractAmountPerCustomer).unit}</span>
                  </div>
                </div>
                <div className={styles.figureBlock}>
                  <div className={styles.figureLabel}>Top5 客户集中度</div>
                  <div className={styles.figureNumberRow}>
                    <span className={styles.figureNumber}>{formatShare(Number((data.customers.top5Concentration * eased).toFixed(2)))}</span>
                  </div>
                </div>
              </div>
            )}
            {!data.teams.topOwners ? (
              <p className={styles.note}>实名负责人与客户榜单仅向不受行级数据限制的管理角色展示；当前展示全公司非个人汇总指标。</p>
            ) : null}
          </>
        );
      case "payment": {
        const amountParts = formatAmountParts(data.kpis.paymentAmount * eased);
        const maxQ = Math.max(0, ...data.payment.quarterly.map((q) => q.amount));
        return (
          <>
            <div className={styles.splitGrid}>
              <div>
                <div className={styles.figureBlock} style={{ borderTop: "1px solid rgba(255,255,255,0.09)" }}>
                  <div className={styles.figureLabel}>{data.year} 年确认/对账实收</div>
                  <div className={styles.figureNumberRow}>
                    <span className={styles.figureNumber}>{amountParts.value}</span>
                    <span className={styles.figureUnit}>{amountParts.unit}</span>
                  </div>
                  <div className={styles.figureNumberRow} style={{ marginTop: 10 }}>
                    <YoyBadge value={data.kpis.paymentYoy} />
                    <span className={styles.figureDesc} style={{ marginTop: 0 }}>{data.kpis.paymentCount} 笔实收</span>
                  </div>
                </div>
                <div className={styles.figureBlock}>
                  <div className={styles.figureLabel}>银行转账占实收金额比</div>
                  <div className={styles.figureNumberRow}>
                    <span className={styles.figureNumber}>
                      {data.payment.bankTransferShare === null ? "—" : formatShare(Number((data.payment.bankTransferShare * eased).toFixed(2)))}
                    </span>
                  </div>
                </div>
              </div>
              <div className={styles.quarterPanel}>
                <div className={styles.quarterGrid}>
                  {data.payment.quarterly.map((q, index) => {
                    const barT = easeOutCubic(Math.max(0, Math.min(1, t * 1.5 - index * 0.12)));
                    const heightPct = maxQ > 0 ? (q.amount / maxQ) * 100 * barT : 0;
                    return (
                      <div className={styles.quarterCol} key={q.quarter}>
                        <div className={styles.quarterValue}>{formatWanCompact(q.amount * barT)}</div>
                        <div className={styles.quarterBarTrack}>
                          <div
                            className={styles.quarterBar}
                            style={{
                              height: `${Math.max(0, heightPct)}%`,
                              background: index % 2 === 0 ? STORY_COLORS.teal : STORY_COLORS.gold
                            }}
                          />
                        </div>
                        <div className={styles.quarterLabel}>{q.quarter}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <p className={styles.note}>{data.notes.paymentNote}</p>
          </>
        );
      }
      case "aging": {
        const aging = data.aging;
        const buckets: { key: keyof typeof aging.buckets; label: string; color: string }[] = [
          { key: "0-30", label: "逾期 0–30 天", color: STORY_COLORS.teal },
          { key: "31-60", label: "逾期 31–60 天", color: STORY_COLORS.blue },
          { key: "61-90", label: "逾期 61–90 天", color: STORY_COLORS.amber },
          { key: "90+", label: "逾期 90 天以上", color: STORY_COLORS.coral }
        ];
        return (
          <>
            <div className={styles.twoColGrid}>
              <div className={styles.figureBlock}>
                <div className={styles.figureLabel}>年末逾期应收总额</div>
                <div className={styles.figureNumberRow}>
                  <span className={styles.figureNumber}>{formatAmountParts(aging.totalOverdueAmount * eased).value}</span>
                  <span className={styles.figureUnit}>{formatAmountParts(aging.totalOverdueAmount).unit}</span>
                </div>
                <div className={styles.figureDesc}>共 {aging.overdueInvoiceCount} 张逾期发票（不含数据质量隔离）</div>
              </div>
              <div className={styles.figureBlock}>
                <div className={styles.figureLabel}>90 天以上逾期金额与占比</div>
                <div className={styles.figureNumberRow}>
                  <span className={styles.figureNumber}>{formatAmountParts(aging.over90Amount * eased).value}</span>
                  <span className={styles.figureUnit}>{formatAmountParts(aging.over90Amount).unit}</span>
                  <span className={`${styles.yoyBadge} ${styles.yoyDown}`}>{formatShare(aging.over90Ratio)}</span>
                </div>
                <div className={styles.figureDesc}>90+ 占全部逾期应收的比例</div>
              </div>
            </div>
            <div className={styles.stackedBar} role="img" aria-label="年末逾期账龄四桶构成">
              {buckets.map((bucket) => {
                const val = aging.buckets[bucket.key];
                const pct = aging.totalOverdueAmount > 0 ? (val / aging.totalOverdueAmount) * 100 * eased : 0;
                return <div key={bucket.key} style={{ width: `${pct}%`, background: bucket.color }} />;
              })}
            </div>
            <div className={styles.legendGrid}>
              {buckets.map((bucket) => {
                const val = aging.buckets[bucket.key];
                const pct = aging.totalOverdueAmount > 0 ? (val / aging.totalOverdueAmount) * 100 : 0;
                return (
                  <div className={styles.statLine} key={bucket.key} style={{ borderLeftColor: bucket.color }}>
                    <span className={styles.statLineLabel}>{bucket.label}</span>
                    <span className={styles.statLineValue}>{formatWanCompact(val)}</span>
                    <span className={styles.statLineSub}>占逾期 {formatShare(Number(pct.toFixed(2)))}</span>
                  </div>
                );
              })}
            </div>
            {aging.dataQualityExcludedInvoiceCount > 0 || aging.dataQualityExcludedAmount > 0 ? (
              <div className={styles.callout}>
                另有 {aging.dataQualityExcludedInvoiceCount} 张发票、{formatCurrency(aging.dataQualityExcludedAmount)} 因数据质量规则隔离，未计入逾期应收。
              </div>
            ) : null}
            <p className={styles.note}>{data.notes.overdueNote}</p>
          </>
        );
      }
      case "finale":
        return (
          <div className={styles.finaleWrap}>
            <div className={styles.confettiLayer} aria-hidden="true">
              {CONFETTI_PIECES.map((piece) => (
                <span
                  key={piece.id}
                  className={styles.confettiPiece}
                  style={{ left: piece.left, background: piece.color, animationDelay: piece.delay }}
                />
              ))}
            </div>
            <div className={styles.eyebrow}>{data.narrative.nextFocus}</div>
            <div className={styles.yearBridge}>
              <span>{data.year}</span>
              <ArrowRightOutlined style={{ fontSize: 30, color: "#e5b85c" }} aria-hidden="true" />
              <span>{data.year + 1}</span>
            </div>
            <div className={styles.keywordsRow}>
              {data.narrative.keywords.map((word, index) => (
                <div className={styles.keywordItem} key={`${word}-${index}`}>{word}</div>
              ))}
            </div>
            <p className={styles.summaryLine}>{data.narrative.summaryLine}</p>
            <div className={styles.actionRow}>
              <Link href="/dashboard" className={styles.actionPrimary} aria-label="进入工作台">
                <span>进入工作台</span>
                <ArrowRightOutlined aria-hidden="true" />
              </Link>
              <Link
                href={`/statistics/annual-summary?year=${data.year}`}
                className={styles.actionSecondary}
                aria-label={`查看 ${data.year} 完整年度总结`}
              >
                <FileTextOutlined aria-hidden="true" />
                <span>查看完整年度总结</span>
              </Link>
              <button type="button" className={styles.actionSecondary} onClick={onReplay} aria-label="重新播放">
                <ReloadOutlined aria-hidden="true" />
                <span>重新播放</span>
              </button>
            </div>
          </div>
        );
    }
  };

  return (
    <div className={styles.sceneInner}>
      <div className={styles.eyebrow}>{scene.eyebrow}</div>
      <h1 className={styles.sceneTitle}>{scene.title}</h1>
      <div key={scene.key} className={styles.sceneEnter}>
        {renderBody()}
      </div>
    </div>
  );
}
