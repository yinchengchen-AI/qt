import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  customerGroupBy: vi.fn(),
  contractGroupBy: vi.fn(),
  employeeGroupBy: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    dictionary: {
      findMany: mocks.findMany,
      count: mocks.count,
    },
    customer: { groupBy: mocks.customerGroupBy },
    contract: { groupBy: mocks.contractGroupBy },
    employeeProfile: { groupBy: mocks.employeeGroupBy },
  },
}));
vi.mock("@/server/audit", () => ({ audit: vi.fn(async () => ({})) }));
vi.mock("@/server/auth/session", () => ({ requireSession: mocks.requireSession }));

import { GET } from "@/app/api/dictionaries/route";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from "@/lib/shared/permissions";

const OPS_USER = {
  id: "u-ops",
  employeeNo: "ops01",
  name: "运营",
  email: "ops@example.com",
  roleCode: "OPS",
  permissions: [],
};

function get(query: string) {
  return GET(new Request(`http://localhost/api/dictionaries${query}`));
}

describe("GET /api/dictionaries 旧下拉/树分支读权限双通道", () => {
  beforeEach(() => {
    _resetRuntimePermissionsForTests();
    vi.clearAllMocks();
    mocks.requireSession.mockResolvedValue(OPS_USER);
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
    mocks.customerGroupBy.mockResolvedValue([]);
    mocks.contractGroupBy.mockResolvedValue([]);
    mocks.employeeGroupBy.mockResolvedValue([]);
  });

  afterEach(() => {
    _resetRuntimePermissionsForTests();
  });

  it("仅有 SYSTEM_CONFIG.READ：REGION tree=true 返回 200 树形结构", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }]);
    mocks.findMany.mockResolvedValueOnce([
      { id: "p1", code: "R11", label: "浙江省", parentCode: null, sort: 1, isActive: true },
      { id: "c1", code: "R11.01", label: "杭州市", parentCode: "R11", sort: 1, isActive: true },
    ]);

    const res = await get("?category=REGION&tree=true");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ id: "p1", code: "R11", label: "浙江省", parentCode: null });
    expect(body.data[0].children).toHaveLength(1);
    expect(body.data[0].children[0]).toMatchObject({ id: "c1", code: "R11.01", parentCode: "R11" });
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { category: "REGION", isActive: true } }),
    );
  });

  it("仅有 SYSTEM_CONFIG.READ：旧下拉分支返回 200 且保持 { code, label }[] 结构", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }]);
    mocks.findMany.mockResolvedValueOnce([
      { code: "SAFETY", label: "安全环保" },
      { code: "MFG", label: "制造业" },
    ]);

    const res = await get("?category=CUSTOMER_INDUSTRY");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.code).toBe(0);
    expect(body.data).toEqual([
      { code: "SAFETY", label: "安全环保" },
      { code: "MFG", label: "制造业" },
    ]);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { category: "CUSTOMER_INDUSTRY", isActive: true },
      orderBy: { sort: "asc" },
      select: { code: true, label: true },
    });
  });

  it("仅有旧 DICTIONARY.READ：两个旧分支仍向后兼容返回 200；分页分支也放行", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.READ] }]);

    expect((await get("?category=REGION&tree=true")).status).toBe(200);
    expect((await get("?category=CUSTOMER_INDUSTRY")).status).toBe(200);

    mocks.findMany.mockResolvedValueOnce([
      { id: "d1", category: "CUSTOMER_INDUSTRY", code: "A", label: "A", isActive: true, sort: 0 },
    ]);
    mocks.count.mockResolvedValueOnce(1);
    const paged = await get("?category=CUSTOMER_INDUSTRY&page=1&pageSize=50&includeInactive=true");
    expect(paged.status).toBe(200);
    const body = await paged.json();
    expect(body.data.total).toBe(1);
    expect(body.data.page).toBe(1);
    expect(body.data.pageSize).toBe(50);
  });

  it("既无 SYSTEM_CONFIG.READ 也无 DICTIONARY.READ：旧下拉与树分支均返回 403 且不查库", async () => {
    setRuntimePermissions("OPS", []);

    const treeRes = await get("?category=REGION&tree=true");
    expect(treeRes.status).toBe(403);
    expect((await treeRes.json()).code).not.toBe(0);

    const legacyRes = await get("?category=CUSTOMER_INDUSTRY");
    expect(legacyRes.status).toBe(403);
    expect((await legacyRes.json()).code).not.toBe(0);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("未登录返回 401", async () => {
    mocks.requireSession.mockRejectedValueOnce(new ApiError(ERROR_CODES.UNAUTHORIZED, "请先登录", 401));
    const res = await get("?category=REGION&tree=true");
    expect(res.status).toBe(401);
  });
});
