// AI 用量统计 service/接口回归测试（隔离测试库 qt_biz_ci_test）
//
// 覆盖:
//   - 权限: 默认 SALES 与仅 OPERATION_LOG.READ → 403；仅 AI_USAGE.READ → 200；导出需 AI_USAGE.EXPORT
//   - 列表 + 汇总口径: 总调用 / 缓存命中率 / token 合计 / 成本合计 / 失败数 / 平均耗时
//   - 过滤: model / userId / cacheHit / status / userKeyword(姓名/工号) / 时间范围
//   - 分页: page/pageSize；看板合并/关联 task/feedbackAt；导出 xlsx
//   - buildAiUsageWhere 纯函数
// 数据隔离: 每次运行使用唯一 FEATURE 标签，记录创建行精确 id，afterAll 用 runCleanupSteps 按 id 自清理。
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/server/db/prisma';
import type { SessionUser } from '@/lib/types/session';
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from '@/lib/shared/permissions';
import { businessIsoDate, startOfBusinessDay } from '@/lib/shared/business-date';
import { runCleanupSteps } from '@/tests/helpers/run-cleanup-steps';
import {
  buildAiUsageWhere,
  exportAiUsageLogs,
  getAiUsageDashboard,
  listAiUsageLogs,
} from '@/server/services/ai/usage';

const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const FEATURE = `TEST_AI_USAGE_${TAG}`;

let adminUser: SessionUser;
let salesUser: SessionUser;
const usageLogIds: string[] = [];
const taskIds: string[] = [];
let firstLogId = '';
const feedbackAt = new Date(Date.now() - 30_000);

beforeAll(async () => {
  _resetRuntimePermissionsForTests();
  await prisma.$queryRaw`SELECT 1`;
  const [adminRow, salesRow] = await Promise.all([
    prisma.user.findFirst({ where: { role: { code: 'ADMIN' }, deletedAt: null, isSystem: false }, select: { id: true, employeeNo: true, name: true, email: true } }),
    prisma.user.findFirst({ where: { role: { code: 'SALES' }, deletedAt: null, isSystem: false }, select: { id: true, employeeNo: true, name: true, email: true } }),
  ]);
  if (!adminRow || !salesRow) {
    throw new Error('隔离测试库缺少可用的 ADMIN / SALES 用户 fixture');
  }
  adminUser = { ...adminRow, roleCode: 'ADMIN', permissions: [] };
  salesUser = { ...salesRow, roleCode: 'SALES', permissions: [] };

  const fixtures = [
    { feature: FEATURE, userId: adminRow.id, model: 'deepseek-flash', cacheHit: false, promptTokens: 100, completionTokens: 50, costEstimate: 0.00009, latencyMs: 1200, status: 'SUCCESS', feedback: 'HELPFUL', feedbackAt },
    { feature: FEATURE, userId: salesRow.id, model: 'deepseek-flash', cacheHit: true, promptTokens: 0, completionTokens: 0, costEstimate: null, latencyMs: 0, status: 'SUCCESS', feedback: null, feedbackAt: null },
    { feature: FEATURE, userId: adminRow.id, model: 'deepseek-flash', cacheHit: false, promptTokens: 0, completionTokens: 0, costEstimate: null, latencyMs: 300, status: 'FAILURE', errorMessage: 'AI 服务异常 (HTTP 500)', feedback: null, feedbackAt: null },
  ];
  for (const data of fixtures) {
    const row = await prisma.aiUsageLog.create({ data });
    usageLogIds.push(row.id);
  }
  firstLogId = usageLogIds[0] ?? '';
});

afterEach(() => {
  _resetRuntimePermissionsForTests();
});

afterAll(async () => {
  _resetRuntimePermissionsForTests();
  await runCleanupSteps(
    [
      {
        name: '清理测试 AiTask',
        run: () =>
          taskIds.length > 0
            ? prisma.aiTask.deleteMany({ where: { id: { in: [...taskIds] } } })
            : Promise.resolve({ count: 0 }),
      },
      {
        name: '清理测试 AiUsageLog',
        run: () =>
          usageLogIds.length > 0
            ? prisma.aiUsageLog.deleteMany({ where: { id: { in: [...usageLogIds] } } })
            : Promise.resolve({ count: 0 }),
      },
    ],
    () => prisma.$disconnect(),
  );
});

describe('buildAiUsageWhere 纯函数', () => {
  it('组合过滤: feature/status/cacheHit/userIds/时间范围', () => {
    const from = new Date('2026-10-01T00:00:00Z');
    const to = new Date('2026-10-21T00:00:00Z');
    const where = buildAiUsageWhere({
      feature: FEATURE,
      status: 'FAILURE',
      cacheHit: false,
      userIds: ['u1', 'u2'],
      from,
      to,
    });
    expect(where).toEqual({
      feature: FEATURE,
      status: 'FAILURE',
      cacheHit: false,
      userId: { in: ['u1', 'u2'] },
      createdAt: { gte: from, lte: to },
    });
  });

  it('空条件 → 空 where；新 model/userId 条件仅非空展开且 userIds 优先', () => {
    expect(buildAiUsageWhere({})).toEqual({});
    expect(buildAiUsageWhere({ model: 'deepseek-flash', userId: 'u-9' })).toEqual({
      model: 'deepseek-flash',
      userId: { in: ['u-9'] },
    });
    expect(buildAiUsageWhere({ model: 'deepseek-flash', userId: 'u-9', userIds: ['__no_match__'] })).toEqual({
      model: 'deepseek-flash',
      userId: { in: ['__no_match__'] },
    });
  });
});

describe('AI 用量统计 (真实 DB)', () => {
  it('SALES 默认权限（无 AI_USAGE）→ 403', async () => {
    await expect(listAiUsageLogs(salesUser, { page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 403 });
  });

  it('SALES 仅授 AI_USAGE.READ → listAiUsageLogs 返回 200 等价结果', async () => {
    try {
      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
      const r = await listAiUsageLogs(salesUser, { page: 1, pageSize: 20, feature: FEATURE });
      expect(r.total).toBe(3);
      expect(r.list).toHaveLength(3);
      expect(r.summary.totalCalls).toBe(3);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });

  it('SALES 仅授 OPERATION_LOG.READ（无 AI_USAGE）→ listAiUsageLogs 抛 403', async () => {
    try {
      setRuntimePermissions('SALES', [{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }]);
      await expect(listAiUsageLogs(salesUser, { page: 1, pageSize: 20, feature: FEATURE })).rejects.toMatchObject({ status: 403 });
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });

  it('ADMIN 按 feature 过滤: 列表 + 汇总口径正确', async () => {
    const r = await listAiUsageLogs(adminUser, { page: 1, pageSize: 20, feature: FEATURE });
    expect(r.total).toBe(3);
    expect(r.list).toHaveLength(3);
    expect(r.summary.totalCalls).toBe(3);
    expect(r.summary.cacheHitCount).toBe(1);
    expect(r.summary.cacheHitRate).toBe(33);
    expect(r.summary.failureCount).toBe(1);
    expect(r.summary.promptTokens).toBe(100);
    expect(r.summary.completionTokens).toBe(50);
    expect(r.summary.costEstimate).toBeCloseTo(0.00009, 6);
    expect(r.summary.avgLatencyMs).toBe(500); // (1200 + 0 + 300) / 3
    const hit = r.list.find((x) => x.cacheHit);
    expect(hit?.userName).toBe(salesUser.name);
    expect(hit?.userEmployeeNo).toBe(salesUser.employeeNo);
    const withFeedback = r.list.find((x) => x.feedback === 'HELPFUL');
    expect(withFeedback?.feedbackAt).toBe(feedbackAt.toISOString());
    expect(r.list.every((x) => x.feedbackAt === null || typeof x.feedbackAt === 'string')).toBe(true);
  });

  it('cacheHit / status 过滤', async () => {
    const hits = await listAiUsageLogs(adminUser, { page: 1, pageSize: 20, feature: FEATURE, cacheHit: true });
    expect(hits.total).toBe(1);
    const failures = await listAiUsageLogs(adminUser, { page: 1, pageSize: 20, feature: FEATURE, status: 'FAILURE' });
    expect(failures.total).toBe(1);
    expect(failures.list[0]?.errorMessage).toContain('HTTP 500');
  });

  it('model / userId 精确过滤', async () => {
    const r = await listAiUsageLogs(adminUser, {
      page: 1,
      pageSize: 20,
      feature: FEATURE,
      model: 'deepseek-flash',
      userId: salesUser.id,
    });
    expect(r.total).toBe(1);
    expect(r.list[0]?.userId).toBe(salesUser.id);
    const miss = await listAiUsageLogs(adminUser, { page: 1, pageSize: 20, feature: FEATURE, model: 'non-existent-model' });
    expect(miss.total).toBe(0);
  });

  it('userKeyword (工号/姓名) 过滤', async () => {
    const byNo = await listAiUsageLogs(adminUser, { page: 1, pageSize: 20, feature: FEATURE, userKeyword: salesUser.employeeNo });
    expect(byNo.total).toBe(1);
    expect(byNo.list[0]?.userId).toBe(salesUser.id);
    const none = await listAiUsageLogs(adminUser, { page: 1, pageSize: 20, feature: FEATURE, userKeyword: `__no_such_user_${TAG}__` });
    expect(none.total).toBe(0);
  });

  it('时间范围过滤', async () => {
    const future = await listAiUsageLogs(adminUser, {
      page: 1,
      pageSize: 20,
      feature: FEATURE,
      from: new Date(Date.now() + 3600_000),
    });
    expect(future.total).toBe(0);
    const past = await listAiUsageLogs(adminUser, {
      page: 1,
      pageSize: 20,
      feature: FEATURE,
      from: new Date(Date.now() - 3600_000),
    });
    expect(past.total).toBe(3);
  });

  it('分页: pageSize=2 第一页 2 行, 第二页 1 行', async () => {
    const p1 = await listAiUsageLogs(adminUser, { page: 1, pageSize: 2, feature: FEATURE });
    expect(p1.list).toHaveLength(2);
    expect(p1.total).toBe(3);
    const p2 = await listAiUsageLogs(adminUser, { page: 2, pageSize: 2, feature: FEATURE });
    expect(p2.list).toHaveLength(1);
  });

  it('getAiUsageDashboard 真实库返回合并 summary/trend、关联 task 与 budget 超集', async () => {
    const task = await prisma.aiTask.create({
      data: {
        kind: 'CONTRACT_PREFILL',
        status: 'SUCCEEDED',
        stage: 'DONE',
        inputFingerprint: `fp-${TAG}`,
        cacheScope: `scope-${TAG}`,
        requestedById: adminUser.id,
        entityType: 'Contract',
        entityId: `contract-${TAG}`,
        usageLogId: firstLogId,
      },
    });
    taskIds.push(task.id);

    const now = new Date();
    const r = await getAiUsageDashboard(adminUser, {
      page: 1,
      pageSize: 20,
      feature: FEATURE,
      from: startOfBusinessDay(now),
      to: now,
    });
    expect(r.total).toBe(3);
    expect(r.summary.totalCalls).toBe(3);
    expect(r.summary.cacheHitCount).toBe(1);
    expect(r.summary.failureCount).toBe(1);
    expect(r.summary.promptTokens).toBe(100);
    expect(r.trend[r.trend.length - 1]).toMatchObject({ date: businessIsoDate(now), callCount: 3 });
    expect(r.byFeature[0]).toMatchObject({ key: FEATURE, callCount: 3 });
    expect(r.budget).toEqual(expect.objectContaining({ mode: expect.stringMatching(/^(WARN|BLOCK)$/) }));
    const linked = r.list.find((x) => x.id === firstLogId);
    expect(linked?.task).toEqual({
      id: task.id,
      status: 'SUCCEEDED',
      kind: 'CONTRACT_PREFILL',
      stage: 'DONE',
      entityType: 'Contract',
      entityId: `contract-${TAG}`,
    });
    expect(r.list.filter((x) => x.id !== firstLogId).every((x) => x.task === null)).toBe(true);
  });

  it('exportAiUsageLogs 真实库导出 xlsx，AI_USAGE.READ 不足以导出', async () => {
    try {
      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }]);
      await expect(exportAiUsageLogs(salesUser, { page: 1, pageSize: 20, feature: FEATURE })).rejects.toMatchObject({ status: 403 });

      setRuntimePermissions('SALES', [{ resource: RESOURCE.AI_USAGE, actions: [ACTION.EXPORT] }]);
      const out = await exportAiUsageLogs(salesUser, { page: 1, pageSize: 20, feature: FEATURE });
      expect(out.fileName).toMatch(/^AI用量明细_.*\.xlsx$/);
      expect(out.buffer.byteLength).toBeGreaterThan(100);
      expect(out.buffer[0]).toBe(0x50);
      expect(out.buffer[1]).toBe(0x4b);
    } finally {
      _resetRuntimePermissionsForTests();
    }
  });
});
