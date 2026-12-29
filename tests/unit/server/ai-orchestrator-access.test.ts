import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/types/session";
const state = vi.hoisted(() => ({
  task: null as null | Record<string, unknown>,
  dbUser: null as null | Record<string, unknown>,
  userQueries: 0,
  contractQueries: 0
}));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    aiTask: { findUnique: async () => state.task },
    user: { findFirst: async () => { state.userQueries += 1; return state.dbUser; } },
    contract: { findFirst: async () => { state.contractQueries += 1; return null; } },
    role: { findUnique: async () => ({ permissions: [] }) }
  }
}));
vi.mock("@/server/storage/presign", () => ({
  getAttachmentForRead: async () => ({ id: "a1", deletedAt: null, contractId: "c1" }),
  canReadAttachment: async () => true
}));
vi.mock("@/server/services/ai/contract-prefill", () => ({
  validatePrefillTarget: async () => { throw new Error("不应在权限检查前调用预填目标查询"); },
  computePrefillMeta: async () => ({}),
  runPrefillProposalWorkflow: async () => ({})
}));
vi.mock("@/server/services/ai/task-runner", () => ({
  enqueueTaskRow: async () => ({}),
  drainAiTasks: async () => ({ started: 0 }),
  kickAiWorker: () => {},
  registerAiTaskHandler: () => {}
}));
import { getOwnTaskStatus } from "@/server/services/ai/orchestrator";
const attacker: SessionUser = { id: "attacker", employeeNo: "A", name: "他人", email: "a@example.com", roleCode: "SALES", permissions: [] };
beforeEach(() => {
  state.userQueries = 0;
  state.contractQueries = 0;
  state.task = {
    id: "t1", kind: "CONTRACT_REVIEW", status: "SUCCEEDED", stage: "DONE", requestedById: "owner-1",
    entityType: "Contract", entityId: "c1", attachmentId: "a1", mode: null, options: {}, result: { secret: true },
    createdAt: new Date(), finishedAt: new Date(), errorCode: null, errorMessage: null, usageLogId: "l1"
  };
  state.dbUser = {
    id: "owner-1", employeeNo: "O1", name: "属主", email: "o@example.com",
    role: { code: "SALES", permissions: [] }
  };
});
describe("AI 任务结果读取安全边界", () => {
  it("非任务属主轮询统一 404, 且不再做后续 DB/模型动作", async () => {
    await expect(getOwnTaskStatus(attacker, "t1")).rejects.toMatchObject({ status: 404 });
    expect(state.userQueries).toBe(0);
    expect(state.contractQueries).toBe(0);
  });
  it("属主角色权限已被撤销时在读取合同业务行前 403, 不返回旧 result", async () => {
    const owner: SessionUser = { ...attacker, id: "owner-1" };
    await expect(getOwnTaskStatus(owner, "t1")).rejects.toMatchObject({ status: 403 });
    expect(state.contractQueries).toBe(0);
  });
  it("属主账号已停用/删除时拒绝 403", async () => {
    state.dbUser = null;
    await expect(getOwnTaskStatus({ ...attacker, id: "owner-1" }, "t1")).rejects.toMatchObject({ status: 403 });
    expect(state.contractQueries).toBe(0);
  });
});
