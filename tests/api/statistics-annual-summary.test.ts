import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/statistics/annual-summary/route";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";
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
vi.mock("@/server/services/statistics/annual-summary", () => ({ getAnnualSummary: vi.fn() }));

const sales = { id: "sales", name: "销售", employeeNo: "S001", email: "sales@example.com", roleCode: "SALES", permissions: [] } as SessionUser;

beforeEach(() => {
  holder.actor = sales;
  vi.mocked(getAnnualSummary).mockReset();
  vi.mocked(getAnnualSummary).mockResolvedValue({ year: 2026, scope: "PERSONAL" } as never);
});

describe("GET /api/statistics/annual-summary", () => {
  it("未登录返回 401", async () => {
    holder.actor = null;
    const response = await GET(new Request("http://localhost/api/statistics/annual-summary"));
    expect(response.status).toBe(401);
  });

  it("拒绝未来年份", async () => {
    const year = new Date().getFullYear() + 1;
    const response = await GET(new Request(`http://localhost/api/statistics/annual-summary?year=${year}`));
    expect(response.status).toBe(400);
    expect(getAnnualSummary).not.toHaveBeenCalled();
  });

  it("按当前登录人取年度数据，忽略越权 targetUserId", async () => {
    const response = await GET(new Request("http://localhost/api/statistics/annual-summary?year=2026&targetUserId=admin"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.code).toBe(0);
    expect(getAnnualSummary).toHaveBeenCalledWith(sales, 2026);
  });
});
