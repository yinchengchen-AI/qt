import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetRuntimePermissionsForTests,
  ACTION,
  RESOURCE,
  setRuntimePermissions,
} from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const DAY_MS = 86_400_000;
const NOW = new Date("2026-12-29T08:00:00.000Z");

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  ensureConfigFresh: vi.fn(async () => undefined),
  getConfig: vi.fn<(key: string) => unknown>(() => 30),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    contract: {
      findMany: mocks.findMany,
    },
  },
}));

vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: mocks.ensureConfigFresh,
  getConfig: mocks.getConfig,
}));

import { getMyTodos } from "@/server/services/contract/workbench";

const salesUser: SessionUser = {
  id: "u-sales",
  employeeNo: "S001",
  name: "销售",
  email: "sales@example.com",
  roleCode: "SALES",
  permissions: [],
};

const contracts = [
  {
    id: "c-20",
    contractNo: "HT-20",
    title: "20 天前生效",
    startDate: new Date(NOW.getTime() - 20 * DAY_MS),
    endDate: new Date(NOW.getTime() + 100 * DAY_MS),
    customer: { name: "客户甲" },
    invoices: [],
  },
  {
    id: "c-5",
    contractNo: "HT-5",
    title: "5 天前生效",
    startDate: new Date(NOW.getTime() - 5 * DAY_MS),
    endDate: new Date(NOW.getTime() + 100 * DAY_MS),
    customer: { name: "客户乙" },
    invoices: [],
  },
  {
    id: "c-35",
    contractNo: "HT-35",
    title: "35 天前生效",
    startDate: new Date(NOW.getTime() - 35 * DAY_MS),
    endDate: new Date(NOW.getTime() + 100 * DAY_MS),
    customer: { name: "客户丙" },
    invoices: [],
  },
];

describe("getMyTodos 未开票参数联动", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    setRuntimePermissions("SALES", [{ resource: RESOURCE.CONTRACT, actions: [ACTION.READ] }]);
    mocks.findMany.mockReset().mockImplementation(
      async (args?: { where?: { renewedFromId?: unknown } }) =>
        args?.where && "renewedFromId" in args.where ? [] : contracts,
    );
    mocks.ensureConfigFresh.mockClear();
    mocks.getConfig.mockReset().mockImplementation((key: string) =>
      key === "linkage.noInvoiceDays" ? 30 : undefined,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetRuntimePermissionsForTests();
  });

  it("linkage.noInvoiceDays 为 10 时 20 天前无票 ACTIVE 合同进入待办而 5 天前不进入", async () => {
    mocks.getConfig.mockImplementation((key: string) =>
      key === "linkage.noInvoiceDays" ? 10 : undefined,
    );
    const todos = await getMyTodos(salesUser);
    const noInvoice = todos.filter((t) => t.type === "no_invoice");
    expect(mocks.ensureConfigFresh).toHaveBeenCalledTimes(1);
    expect(mocks.getConfig).toHaveBeenCalledWith("linkage.noInvoiceDays");
    expect(noInvoice.map((t) => t.contractId)).toEqual(["c-20", "c-35"]);
    expect(noInvoice.some((t) => t.contractId === "c-5")).toBe(false);
    expect(noInvoice[0]).toMatchObject({ dueLabel: "生效 20 天未开票", priority: 3 });
  });

  it("linkage.noInvoiceDays 为 30 时 20 天前不进入，配置缺省回退 30 天常量", async () => {
    const at30 = await getMyTodos(salesUser);
    expect(at30.filter((t) => t.type === "no_invoice").map((t) => t.contractId)).toEqual(["c-35"]);
    expect(at30.some((t) => t.contractId === "c-20" && t.type === "no_invoice")).toBe(false);

    mocks.getConfig.mockReturnValue(undefined);
    const fallback = await getMyTodos(salesUser);
    expect(fallback.filter((t) => t.type === "no_invoice").map((t) => t.contractId)).toEqual(["c-35"]);
    expect(fallback.some((t) => t.contractId === "c-20" && t.type === "no_invoice")).toBe(false);
  });
});
