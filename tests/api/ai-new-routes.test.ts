import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
const state = vi.hoisted(() => ({
  user: { id: "u1", employeeNo: "U1", name: "用户", email: "u1@example.com", roleCode: "ADMIN", permissions: [] } as SessionUser | null,
  prefillCalls: [] as unknown[],
  reviewCalls: [] as unknown[]
}));
vi.mock("@/server/auth/session", () => ({
  requireSession: async () => {
    if (!state.user) throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
    return state.user;
  }
}));
vi.mock("@/server/services/ai/orchestrator", () => ({
  buildCapabilities: () => ({ configured: true, enabled: { prefill: true, review: true, businessReport: true }, limits: { prefillPerHour: 30, reviewPerHour: 20 } }),
  getOwnTaskStatus: async (_u: unknown, id: string) => ({ id, status: "SUCCEEDED", result: { ok: true } }),
  submitAiUsageFeedback: async (_u: unknown, id: string, feedback: string) => ({ id, feedback }),
  enqueuePrefillTask: async (_u: unknown, input: unknown) => { state.prefillCalls.push(input); return { taskId: "pt1", status: "PENDING", reused: false }; },
  enqueueReviewTask: async (_u: unknown, cid: string, input: unknown) => { state.reviewCalls.push({ cid, input }); return { taskId: "rt1", status: "PENDING", reused: false }; },
  getContractReviewPageState: async (_u: unknown, cid: string, att?: string) => ({ contractId: cid, att, task: null })
}));
import { GET as capabilitiesGET } from "@/app/api/ai/capabilities/route";
import { POST as prefillPOST } from "@/app/api/contracts/ai-prefill/route";
import { GET as reviewGET, POST as reviewPOST } from "@/app/api/contracts/[id]/ai-review/route";
import { GET as taskGET } from "@/app/api/ai/tasks/[id]/route";
import { POST as feedbackPOST } from "@/app/api/ai/usage/[id]/feedback/route";
import { POST as weeklyPOST } from "@/app/api/jobs/weekly-report/route";
import { POST as genericJobPOST } from "@/app/api/jobs/[job]/route";
beforeEach(() => {
  state.user = { id: "u1", employeeNo: "U1", name: "用户", email: "u1@example.com", roleCode: "ADMIN", permissions: [] };
  state.prefillCalls = [];
  state.reviewCalls = [];
});
function jsonReq(url: string, method: string, body?: unknown) {
  return new Request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
}
describe("新 AI 路由契约", () => {
  it("capabilities 未登录 401, 登录返回配置摘要", async () => {
    state.user = null;
    expect((await capabilitiesGET(jsonReq("http://localhost/api/ai/capabilities", "GET"))).status).toBe(401);
    state.user = { ...state.user!, id: "u1" };
    const okRes = await capabilitiesGET(jsonReq("http://localhost/api/ai/capabilities", "GET"));
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).data.enabled.review).toBe(true);
  });
  it("预填路由 Zod .strict 拒绝夹带 model 等额外参数, EDIT 必须给 contractId", async () => {
    expect((await prefillPOST(jsonReq("http://localhost/api/contracts/ai-prefill", "POST", { attachmentId: "a1", mode: "EDIT" }))).status).toBe(400);
    expect((await prefillPOST(jsonReq("http://localhost/api/contracts/ai-prefill", "POST", { attachmentId: "a1", mode: "CREATE", model: "deepseek-v4-pro" }))).status).toBe(400);
    expect(state.prefillCalls).toHaveLength(0);
    const ok = await prefillPOST(jsonReq("http://localhost/api/contracts/ai-prefill", "POST", { attachmentId: "a1", mode: "CREATE" }));
    expect(ok.status).toBe(200);
    expect(state.prefillCalls).toHaveLength(1);
  });
  it("合同研判 GET/POST 与任务轮询、反馈路由正常转发", async () => {
    const ctx = { params: Promise.resolve({ id: "c1" }) };
    const g = await reviewGET(jsonReq("http://localhost/api/contracts/c1/ai-review?attachmentId=a9", "GET"), ctx);
    expect(g.status).toBe(200);
    expect((await g.json()).data.att).toBe("a9");
    const p = await reviewPOST(jsonReq("http://localhost/api/contracts/c1/ai-review", "POST", { attachmentId: "a9", focus: "回款" }), ctx);
    expect(p.status).toBe(200);
    expect(state.reviewCalls[0]).toMatchObject({ cid: "c1", input: { attachmentId: "a9", focus: "回款" } });
    const t = await taskGET(jsonReq("http://localhost/api/ai/tasks/t1", "GET"), { params: Promise.resolve({ id: "t1" }) });
    expect(t.status).toBe(200);
    expect((await feedbackPOST(jsonReq("http://localhost/api/ai/usage/l1/feedback", "POST", { feedback: "GOOD" }), { params: Promise.resolve({ id: "l1" }) })).status).toBe(400);
    expect((await feedbackPOST(jsonReq("http://localhost/api/ai/usage/l1/feedback", "POST", { feedback: "HELPFUL" }), { params: Promise.resolve({ id: "l1" }) })).status).toBe(200);
  });
  it("两个周报旧入口都返回 410, 不再产生任何任务调用", async () => {
    const r1 = await weeklyPOST();
    expect(r1.status).toBe(410);
    const r2 = await genericJobPOST(jsonReq("http://localhost/api/jobs/weekly-business-report", "POST"), { params: Promise.resolve({ job: "weekly-business-report" }) });
    expect(r2.status).toBe(410);
  });
});
