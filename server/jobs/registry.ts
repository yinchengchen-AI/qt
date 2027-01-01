import { tickPublishableDrafts, tickCompletionCandidates } from "@/server/jobs/contract-automation";
import { tickStaleContracts } from "@/server/jobs/stale-contract";
import { runMessageArchive } from "@/server/jobs/message-archive";
import { runMessageRecyclePurge } from "@/server/jobs/message-recycle-purge";
import { runCertificateExpiryCheck } from "@/server/jobs/certificate-expiry-check";
import { runAgingSnapshot } from "@/server/jobs/aging-snapshot";
import { runRiskScoreSnapshot } from "@/server/jobs/risk-score-snapshot";
import { runContractRenewalRemind } from "@/server/jobs/contract-renewal-remind";
import { runDailyLinkageCheck } from "@/server/jobs/daily-linkage-check";
import { runAiMaintenanceDetailed } from '@/server/jobs/ai-maintenance';
import { runScheduledAiWorker } from "@/server/services/ai/orchestrator";
import { runAuditLogArchive } from '@/server/services/system/archive';

export type JobRunContext = {
  now: Date;
  actorId?: string;
  jobRunId: string;
};

export type JobHandlerResult = {
  created?: number;
  scanned?: number;
  updated?: number;
  summary?: Record<string, unknown>;
  /** 业务层捕获部分失败时返回 error，执行器据此标记为 PARTIAL */
  error?: string;
};

export type JobDefinition = {
  code: string;
  name: string;
  description: string;
  scheduleText: string;
  timeoutMs: number;
  inRunAll: boolean;
  minIntervalHours?: number;
  manualEnabled: boolean;
  run: (ctx: JobRunContext) => Promise<JobHandlerResult>;
};

/** 把 JobResult 风格返回值映射为 JobHandlerResult，summary 去掉 durationMs 避免与外层真实计时混淆 */
function wrap(
  res: { created?: number; scanned?: number; updated?: number; error?: string } & Record<string, unknown>
): JobHandlerResult {
  const { durationMs: _durationMs, ...summary } = res;
  return {
    created: res.created,
    scanned: res.scanned,
    ...(res.updated !== undefined ? { updated: res.updated } : {}),
    ...(res.error !== undefined ? { error: res.error } : {}),
    summary,
  };
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;

export const JOB_DEFINITIONS: readonly JobDefinition[] = [
  {
    code: "contract-expiring",
    name: "合同到期提醒",
    description: "扫描 30/7/1 天内到期的生效合同，向合同负责人与管理员发送到期提醒（按日去重）",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => {
      const { contractExpiringJob } = await import("./runner");
      return wrap(await contractExpiringJob(ctx.now));
    },
  },
  {
    code: "invoice-overdue",
    name: "发票逾期提醒",
    description: "扫描开票满 30 天且未全额回款的发票，向负责人、管理员与财务发送逾期提醒",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => {
      const { invoiceOverdueJob } = await import("./runner");
      return wrap(await invoiceOverdueJob(ctx.now));
    },
  },
  {
    code: "contract-auto-publish",
    name: "合同自动发布",
    description: "将字段与附件已齐备的草稿合同自动发布为生效状态",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async () => wrap(await tickPublishableDrafts()),
  },
  {
    code: "contract-auto-complete",
    name: "合同自动完结",
    description: "将已过止期且开票、回款均达 100% 的生效合同自动完结",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => wrap(await tickCompletionCandidates(ctx.now)),
  },
  {
    code: "contract-stale-notify",
    name: "合同过期未结清提醒",
    description: "提醒已过止期但仍未完结（未足额回款或待补开发票）合同的负责人与管理员跟进（按日去重）",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => wrap(await tickStaleContracts(ctx.now)),
  },
  {
    code: "message-archive",
    name: "消息归档",
    description: "将已读超过保留天数（默认 90 天）的站内信迁移到消息归档表，单批最多 1000 条",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => {
      const r = await runMessageArchive(ctx.now);
      return {
        created: r.archived,
        scanned: r.batch,
        summary: { archived: r.archived, remaining: r.remaining, afterDays: r.afterDays },
      };
    },
  },
  {
    code: "message-recycle-purge",
    name: "软删消息清除",
    description: "永久清除回收站中超过保留天数（默认 30 天）的软删消息，单批最多 1000 条",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => {
      const r = await runMessageRecyclePurge(ctx.now);
      return {
        updated: r.purged,
        scanned: r.batch,
        summary: { purged: r.purged, remaining: r.remaining, afterDays: r.afterDays },
      };
    },
  },
  {
    code: "certificate-expiry-check",
    name: "证书到期检查",
    description: "扫描 30 天内到期及过期 1 年内的员工证书，按 30/15/7 天与已过期档位发送提醒",
    scheduleText: "每小时整点随 run-all 执行，另每日 09:00 独立 cron 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => {
      const r = await runCertificateExpiryCheck(ctx.now);
      return {
        created: r.sent,
        scanned: r.scanned,
        summary: { ...r },
        ...(r.errors > 0 ? { error: `${r.errors} 条处理失败` } : {}),
      };
    },
  },
  {
    code: "aging-snapshot",
    name: "账龄快照",
    description: "刷新今日应收账龄快照并补齐近 30 天缺失历史快照（历史已冻结日期不改写）",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => {
      const r = await runAgingSnapshot(ctx.now);
      return { updated: r.upserted, summary: { upserted: r.upserted } };
    },
  },
  {
    code: "risk-score-snapshot",
    name: "合同风险快照",
    description: "批量计算生效合同风险评分并写入每日快照，推送风险升档通知与当日汇总",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => wrap(await runRiskScoreSnapshot(ctx.now)),
  },
  {
    code: "contract-renewal-remind",
    name: "续签提醒",
    description: "对到期未续签合同按 14 天冷却与止期变更规则向合同负责人发送续签提醒",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => wrap(await runContractRenewalRemind(ctx.now)),
  },
  {
    code: "daily-linkage-check",
    name: "联动补盲检查",
    description: "检查超期未开票与开票回款偏差合同，按冷却与缺口比例跨档规则发送联动提醒",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async (ctx) => wrap(await runDailyLinkageCheck(ctx.now)),
  },
  {
    code: "ai-maintenance",
    name: "AI 缓存与用量维护",
    description: "清理过期 AI 响应缓存（7 天前），超期 AI 用量明细按系统参数留存天数（默认 180 天）先按东八区日聚合落库再删除",
    scheduleText: "每 24 小时一次（随每小时 run-all 节流检查）",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    minIntervalHours: 24,
    manualEnabled: true,
    run: async (ctx) => {
      const r = await runAiMaintenanceDetailed(ctx.now);
      return {
        created: r.result.created ?? 0,
        scanned: r.result.scanned ?? 0,
        updated: r.result.updated ?? 0,
        summary: r.detail,
      };
    },
  },
  {
    code: "ai-task-worker",
    name: "AI 异步任务队列",
    description: "消费并执行队列中待处理的 AI 异步任务（单轮受时间与并发预算约束）",
    scheduleText: "每小时整点随 run-all 执行",
    timeoutMs: DEFAULT_TIMEOUT_MS,
    inRunAll: true,
    manualEnabled: true,
    run: async () => wrap(await runScheduledAiWorker()),
  },
  {
    code: 'audit-log-archive',
    name: '审计日志归档清理',
    description: '将超过保留年限的操作日志压缩上传至 MinIO 备份，校验成功后删除数据库超期记录',
    scheduleText: '每天一次（随每小时 run-all 按 24h 最小间隔节流），另每月 1 号 cron 强制执行',
    timeoutMs: 10 * 60_000,
    inRunAll: true,
    minIntervalHours: 24,
    manualEnabled: true,
    run: async (ctx) =>
      runAuditLogArchive({ now: ctx.now, actorId: ctx.actorId, jobRunId: ctx.jobRunId }),
  },
];

const JOB_MAP = new Map<string, JobDefinition>(JOB_DEFINITIONS.map((j) => [j.code, j]));

export function getJobDefinition(code: string): JobDefinition | undefined {
  return JOB_MAP.get(code);
}
