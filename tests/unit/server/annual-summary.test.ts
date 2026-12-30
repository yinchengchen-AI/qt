import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/lib/types/session";
import type { AnnualAgingData } from "@/lib/types/annual-summary";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";
import { getAnnualAgingAt, getOverview, getTimeSeries } from "@/server/services/statistics";
import { getAnnualDimensions } from "@/server/services/statistics/annual-dimensions";
import { prisma } from "@/server/db/prisma";

vi.mock("@/server/services/statistics", () => ({
  getOverview: vi.fn(),
  getTimeSeries: vi.fn(),
  getAnnualAgingAt: vi.fn()
}));
vi.mock("@/server/services/statistics/annual-dimensions", () => ({ getAnnualDimensions: vi.fn() }));
vi.mock("@/server/db/prisma", () => ({
  prisma: {
    contract: { aggregate: vi.fn() },
    customer: { count: vi.fn() },
    dictionary: { findMany: vi.fn() }
  }
}));

const admin = { id: "admin", name: "管理员", employeeNo: "A001", roleCode: "ADMIN" } as SessionUser;
const sales = { id: "sales", name: "销售", employeeNo: "S001", roleCode: "SALES" } as SessionUser;
const overview = (contractAmount: number, invoiceAmount: number, paymentAmount: number, contractCount: number) => ({
  contractAmount,
  invoiceAmount,
  paymentAmount,
  unpaidAmount: Math.max(0, invoiceAmount - paymentAmount),
  invoiceRate: contractAmount > 0 ? invoiceAmount / contractAmount * 100 : 0,
  paymentRate: invoiceAmount > 0 ? paymentAmount / invoiceAmount * 100 : 0,
  contractCount,
  invoiceCount: 1,
  paymentCount: 1
});
const aging: AnnualAgingData = {
  buckets: { "0-30": 100, "31-60": 0, "61-90": 0, "90+": 20 },
  totalReceivable: 120,
  over90Amount: 20,
  over90Ratio: 16.67,
  dataQualityExcludedAmount: 0,
  dataQualityExcludedInvoiceCount: 0,
  customers: []
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOverview)
    .mockResolvedValueOnce(overview(1100, 600, 300, 11))
    .mockResolvedValueOnce(overview(1000, 500, 250, 10));
  vi.mocked(getTimeSeries).mockResolvedValue([
    { month: "2026-01", contractAmount: 1100, invoiceAmount: 600, paymentAmount: 300 }
  ]);
  vi.mocked(getAnnualAgingAt).mockResolvedValue({ ...aging, buckets: { ...aging.buckets } });
  vi.mocked(getAnnualDimensions).mockResolvedValue({
    team: [{ key: "admin", name: "管理员", employeeNo: "A001", contractCount: 11, contractAmount: 1100, invoiceAmount: 600, paymentAmount: 300 }],
    customers: Array.from({ length: 6 }, (_, index) => ({
      key: `c${index}`,
      name: `客户${index}`,
      code: null,
      contractCount: 1,
      contractAmount: 100,
      invoiceAmount: 50,
      paymentAmount: 25
    })),
    regions: [],
    serviceTypes: [{ key: "OTHER", contractCount: 11, contractAmount: 1100 }],
    activeCustomerCount: 6
  });
  vi.mocked(prisma.contract.aggregate).mockResolvedValue({
    _count: { _all: 2 },
    _sum: { totalAmount: 200 }
  } as never);
  vi.mocked(prisma.customer.count).mockResolvedValueOnce(8).mockResolvedValueOnce(5);
  vi.mocked(prisma.dictionary.findMany).mockResolvedValue([]);
});

describe("getAnnualSummary", () => {
  it("组合同比、客户、续签和完整维度，日期对外为 ISO string", async () => {
    const result = await getAnnualSummary(admin, 2026, new Date(2026, 11, 4, 10, 30));

    expect(result.scope).toBe("COMPANY");
    expect(result.team).toHaveLength(1);
    expect(result.yoy).toEqual({
      contractAmount: 10,
      invoiceAmount: 20,
      paymentAmount: 20,
      contractCount: 10,
      newCustomers: 60
    });
    expect(result.customerStats).toEqual({ newCount: 8, previousNewCount: 5, activeCount: 6, top5Concentration: 45.45 });
    expect(result.contractStats).toMatchObject({ newCount: 9, renewalCount: 2, renewalAmount: 200 });
    expect(result.range.from).toBe(new Date(2026, 0, 1).toISOString());
    expect(typeof result.range.to).toBe("string");
    expect(result.aging.totalReceivable).toBe(120);
  });

  it("受限角色返回个人范围且不下发团队排行", async () => {
    const result = await getAnnualSummary(sales, 2026, new Date(2026, 11, 4, 10, 30));

    expect(result.scope).toBe("PERSONAL");
    expect(result.scopeLabel).toContain("销售");
    expect(result.team).toBeNull();
  });

  it("SERVICE_TYPE 字典查询不按 isActive 过滤且已停用自定义类型的 label 取字典名称", async () => {
    const inactiveRow = { code: "OLD_CUSTOM", label: "已停用自定义类型", isActive: false };
    vi.mocked(prisma.dictionary.findMany).mockImplementation((async (args?: { where?: { isActive?: boolean } }) => {
      const where = (args as { where?: { isActive?: boolean } } | undefined)?.where;
      if (where && typeof where.isActive === "boolean" && where.isActive !== inactiveRow.isActive) {
        return [];
      }
      return [inactiveRow];
    }) as never);
    vi.mocked(getAnnualDimensions).mockResolvedValueOnce({
      team: [],
      customers: [],
      regions: [],
      serviceTypes: [{ key: "OLD_CUSTOM", contractCount: 3, contractAmount: 500 }],
      activeCustomerCount: 0,
    });

    const result = await getAnnualSummary(admin, 2026, new Date(2026, 11, 4, 10, 30));

    expect(prisma.dictionary.findMany).toHaveBeenCalledWith({
      where: { category: "SERVICE_TYPE" },
      select: { code: true, label: true },
    });
    expect(result.contractStats.byServiceType).toEqual([
      { key: "OLD_CUSTOM", contractCount: 3, contractAmount: 500, label: "已停用自定义类型" },
    ]);
  });
});
