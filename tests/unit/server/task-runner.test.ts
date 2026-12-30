import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiTask } from "@prisma/client";

const state = vi.hoisted(() => ({
  activeCount: 0,
  hourlyCount: 0,
  activeSame: null as AiTask | null,
  completed: null as AiTask | null,
  recentForce: null as unknown,
  raced: null as AiTask | null,
  updateCalls: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
  created: [] as Array<Record<string, unknown>>,
  forceP2002: false,
  queryRaw: vi.fn(async (..._args: unknown[]): Promise<AiTask[]> => [])
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => state.queryRaw(...args),
    aiTask: {
      findFirst: async (args: { where: Record<string, unknown> }) => {
        if ("dedupeKey" in args.where) return state.activeSame;
        if (args.where.status === "SUCCEEDED") return state.completed;
        return state.recentForce;
      },
      findUnique: async () => state.raced,
      count: async (args: { where: { status?: { in?: string[] } } }) => args.where.status?.in ? state.activeCount : state.hourlyCount,
      create: async (args: { data: Record<string, unknown> }) => {
        if (state.forceP2002) throw new (await import("@prisma/client")).Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "7" });
        state.created.push(args.data);
        return { id: `new-${state.created.length}`, ...args.data, attemptCount: 0, maxAttempts: 2 } as unknown as AiTask;
      },
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        state.updateCalls.push(args);
        return { count: 1 };
      }
    }
  }
}));

import { drainAiTasks, enqueueTaskRow, runClaimedAiTask } from "@/server/services/ai/task-runner";

function task(overrides?: Partial<AiTask>): AiTask {
  const now = new Date();
  return {
    id: "t1", kind: "CONTRACT_PREFILL", status: "RUNNING", stage: "RUNNING", dedupeKey: "dk",
    inputFingerprint: "fp", cacheScope: "cs", requestedById: "u1", entityType: null, entityId: null,
    attachmentId: "a1", mode: "CREATE", options: {}, result: null, outcome: null, usageLogId: null,
    errorCode: null, errorMessage: null, attemptCount: 1, maxAttempts: 2, runAfter: now, leaseUntil: new Date(now.getTime() + 60_000),
    startedAt: now, finishedAt: null, createdAt: now, updatedAt: now, ...overrides
  } as AiTask;
}

function baseEnqueue(overrides?: Partial<Parameters<typeof enqueueTaskRow>[0]>) {
  return {
    kind: "CONTRACT_PREFILL" as const, userId: "u1", cacheScope: "cs", inputFingerprint: "fp",
    activeKey: "dk", hourlyLimit: 30, ...overrides
  };
}

beforeEach(() => {
  state.activeCount = 0;
  state.hourlyCount = 0;
  state.activeSame = null;
  state.completed = null;
  state.recentForce = null;
  state.raced = null;
  state.updateCalls = [];
  state.created = [];
  state.forceP2002 = false;
  state.queryRaw.mockReset().mockResolvedValue([]);
});

describe("drainAiTasks 并发唤醒语义", () => {
  it("joinExisting:false 在已有 drain 运行时立即返回 alreadyRunning，默认调用仍等待同一 drain", async () => {
    let releaseQuery!: (rows: AiTask[]) => void;
    const gate = new Promise<AiTask[]>((resolve) => {
      releaseQuery = resolve;
    });
    state.queryRaw.mockReset().mockReturnValueOnce(gate).mockResolvedValue([]);

    const first = drainAiTasks({ budgetMs: 1000, maxConcurrent: 1 });
    let joining: Promise<{ started: number; alreadyRunning?: boolean }> | null = null;
    try {
      const nonJoining = await Promise.race([
        drainAiTasks({ budgetMs: 1000, maxConcurrent: 1, joinExisting: false }).then(
          (value) => ({ resolved: true as const, value }),
        ),
        new Promise<{ resolved: false }>((resolve) =>
          setTimeout(() => resolve({ resolved: false }), 50),
        ),
      ]);
      expect(nonJoining).toEqual({
        resolved: true,
        value: { started: 0, alreadyRunning: true },
      });

      let joinedSettled = false;
      joining = drainAiTasks({ budgetMs: 1000, maxConcurrent: 1 });
      void joining.then(() => {
        joinedSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(joinedSettled).toBe(false);
      expect(state.queryRaw).toHaveBeenCalledTimes(1);

      releaseQuery([]);
      await expect(first).resolves.toEqual({ started: 0 });
      await expect(joining).resolves.toEqual({ started: 0 });
      expect(state.queryRaw).toHaveBeenCalledTimes(1);
    } finally {
      releaseQuery([]);
      await first.catch(() => undefined);
      if (joining) await joining.catch(() => undefined);
    }
  });
});

describe("enqueueTaskRow 去重与限流", () => {
  it("已有同 activeKey 活动任务时直接附加, 不新建", async () => {
    state.activeSame = task();
    const r = await enqueueTaskRow(baseEnqueue({ force: true }));
    expect(r.reused).toBe(true);
    expect(r.task.id).toBe("t1");
    expect(state.created).toHaveLength(0);
  });

  it("非 force 命中同 inputFingerprint 成功任务复用, force 跳过完成复用", async () => {
    state.completed = task({ id: "done-1", status: "SUCCEEDED", dedupeKey: null });
    expect((await enqueueTaskRow(baseEnqueue())).task.id).toBe("done-1");
    const forced = await enqueueTaskRow(baseEnqueue({ force: true }));
    expect(forced.reused).toBe(false);
    expect(state.created).toHaveLength(1);
  });

  it("并发最多 2 个活动任务、小时限额和 P2002 竞态保护", async () => {
    state.activeCount = 2;
    await expect(enqueueTaskRow(baseEnqueue())).rejects.toMatchObject({ status: 429 });
    state.activeCount = 0;
    state.hourlyCount = 30;
    await expect(enqueueTaskRow(baseEnqueue())).rejects.toMatchObject({ status: 429 });
    state.hourlyCount = 0;
    state.forceP2002 = true;
    state.raced = task({ id: "raced-task" });
    const r = await enqueueTaskRow(baseEnqueue());
    expect(r).toMatchObject({ reused: true, task: { id: "raced-task" } });
  });
});

describe("runClaimedAiTask 租约 fencing 与终态", () => {
  it("成功时原子写 SUCCEEDED 并清 dedupeKey/leaseUntil", async () => {
    const status = await runClaimedAiTask(task(), async () => ({ result: { ok: true }, usageLogId: "log-9" }));
    expect(status).toBe("SUCCEEDED");
    expect(state.updateCalls[0]).toMatchObject({
      where: { id: "t1", status: "RUNNING", attemptCount: 1 },
      data: { status: "SUCCEEDED", dedupeKey: null, leaseUntil: null, usageLogId: "log-9" }
    });
  });

  it("瞬时失败且次数未满时回 PENDING 退避并保留 dedupeKey; 次数已满或非瞬时则 FAILED 清 dedupeKey", async () => {
    const transient = Object.assign(new Error("rate"), { retryable: true });
    const r1 = await runClaimedAiTask(task({ attemptCount: 1, maxAttempts: 2 }), async () => { throw transient; });
    expect(r1).toBe("RETRIED");
    const retryData = state.updateCalls[0]!.data;
    expect(retryData.status).toBe("PENDING");
    expect("dedupeKey" in retryData).toBe(false);
    const r2 = await runClaimedAiTask(task({ attemptCount: 2, maxAttempts: 2 }), async () => { throw transient; });
    expect(r2).toBe("FAILED");
    expect(state.updateCalls[1]!.data).toMatchObject({ status: "FAILED", dedupeKey: null });
    await runClaimedAiTask(task({ attemptCount: 1, maxAttempts: 2 }), async () => { throw new Error("bad input"); });
    expect(state.updateCalls[2]!.data).toMatchObject({ status: "FAILED", dedupeKey: null });
  });
});
