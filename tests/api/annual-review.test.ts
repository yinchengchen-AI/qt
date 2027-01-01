import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getPrompt } from "@/app/api/annual-review/prompt/route";
import { POST as postState } from "@/app/api/annual-review/state/route";
import { GET as getData } from "@/app/api/annual-review/[year]/route";
import { getAnnualReviewPrompt, updateAnnualReviewUserState } from "@/server/services/annual-review/prompt";
import { getAnnualReviewData } from "@/server/services/annual-review/service";
import type { SessionUser } from "@/lib/types/session";
const holder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", () => ({
  requireSession: async () => {
    if (!holder.actor) {
      const { ApiError } = await import("@/server/http/api");
      const { ERROR_CODES } = await import("@/lib/types/errors");
      throw new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401);
    }
    return holder.actor;
  }
}));
vi.mock("@/server/services/annual-review/prompt", () => ({
  getAnnualReviewPrompt: vi.fn(),
  updateAnnualReviewUserState: vi.fn()
}));
vi.mock("@/server/services/annual-review/service", () => ({
  getAnnualReviewData: vi.fn()
}));
const user: SessionUser = {
  id: "u-route-1",
  employeeNo: "ARV01",
  name: "路由测试用户",
  email: "arv-route@example.com",
  roleCode: "SALES",
  permissions: [],
  sessionVersion: 3
};
beforeEach(() => {
  holder.actor = user;
  vi.mocked(getAnnualReviewPrompt).mockReset();
  vi.mocked(updateAnnualReviewUserState).mockReset();
  vi.mocked(getAnnualReviewData).mockReset();
  vi.mocked(getAnnualReviewPrompt).mockResolvedValue({
    reviewYear: 2026, campaignYear: 2027, inWindow: true,
    windowStart: "2026-12-31T16:00:00.000Z", windowEnd: "2027-01-31T15:59:59.999Z",
    canView: true, shouldPrompt: true, showMenuEntry: true,
    state: { startedAt: null, completedAt: null, optOut: false }
  });
  vi.mocked(updateAnnualReviewUserState).mockResolvedValue({
    reviewYear: 2026,
    state: { startedAt: "2027-01-15T00:00:00.000Z", completedAt: null, optOut: false }
  });
  vi.mocked(getAnnualReviewData).mockResolvedValue({ year: 2026, scope: "COMPANY" } as never);
});
describe("年度回顾路由薄层契约", () => {
  it("未登录三个接口均返回 401，且不调用 service", async () => {
    holder.actor = null;
    const r1 = await getPrompt(new Request("http://localhost/api/annual-review/prompt"));
    const r2 = await postState(new Request("http://localhost/api/annual-review/state", {
      method: "POST", body: JSON.stringify({ year: 2026, action: "start" })
    }));
    const r3 = await getData(new Request("http://localhost/api/annual-review/2026"), {
      params: Promise.resolve({ year: "2026" })
    });
    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    expect(getAnnualReviewPrompt).not.toHaveBeenCalled();
    expect(updateAnnualReviewUserState).not.toHaveBeenCalled();
    expect(getAnnualReviewData).not.toHaveBeenCalled();
  });
  it("GET prompt 透传当前 session 用户且禁止 HTTP 缓存", async () => {
    const res = await getPrompt(new Request("http://localhost/api/annual-review/prompt"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(body.code).toBe(0);
    expect(body.data.shouldPrompt).toBe(true);
    expect(getAnnualReviewPrompt).toHaveBeenCalledWith(user);
  });
  it("POST state 接受 start/complete/optOut，拒绝夹带 userId、非法动作与小数年份", async () => {
    for (const action of ["start", "complete", "optOut"] as const) {
      const res = await postState(new Request("http://localhost/api/annual-review/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year: 2026, action })
      }));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(updateAnnualReviewUserState).toHaveBeenLastCalledWith(user, 2026, action);
    }
    vi.mocked(updateAnnualReviewUserState).mockClear();
    const badBodies = [
      { year: 2026, action: "optOut", userId: "someone-else" },
      { year: 2026, action: "reset" },
      { year: 2026.5, action: "start" },
      { year: 1999, action: "start" },
      { year: "2026", action: "start" }
    ];
    for (const raw of badBodies) {
      const res = await postState(new Request("http://localhost/api/annual-review/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(raw)
      }));
      expect(res.status).toBe(400);
    }
    const badJson = await postState(new Request("http://localhost/api/annual-review/state", {
      method: "POST", body: "{not-json"
    }));
    expect(badJson.status).toBe(400);
    expect(updateAnnualReviewUserState).not.toHaveBeenCalled();
  });
  it("GET [year] 校验年份格式，越权错误透传 403", async () => {
    const okRes = await getData(new Request("http://localhost/api/annual-review/2026"), {
      params: Promise.resolve({ year: "2026" })
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    expect(getAnnualReviewData).toHaveBeenCalledWith(user, 2026);
    for (const bad of ["abc", "2026.5", "1999", "99999"]) {
      const res = await getData(new Request(`http://localhost/api/annual-review/${bad}`), {
        params: Promise.resolve({ year: bad })
      });
      expect(res.status).toBe(400);
    }
    const { ApiError } = await import("@/server/http/api");
    const { ERROR_CODES } = await import("@/lib/types/errors");
    vi.mocked(getAnnualReviewData).mockRejectedValueOnce(new ApiError(ERROR_CODES.FORBIDDEN, "无权限", 403));
    const forbidden = await getData(new Request("http://localhost/api/annual-review/2026"), {
      params: Promise.resolve({ year: "2026" })
    });
    expect(forbidden.status).toBe(403);
  });
});
