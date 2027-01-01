import { beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import type { SessionUser } from "@/lib/types/session";
import type { AgingResult } from "@/server/services/statistics";
import { GET } from "@/app/api/statistics/export/route";

const getInvoiceAgingMock = vi.hoisted(() => vi.fn());
const sessionHolder = vi.hoisted(() => ({ actor: null as SessionUser | null }));

vi.mock("@/server/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth/session")>();
  return {
    ...actual,
    requireSession: async (): Promise<SessionUser> => {
      if (!sessionHolder.actor) throw new Error("test actor missing");
      return sessionHolder.actor;
    }
  };
});

vi.mock("@/server/services/statistics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/services/statistics")>();
  return { ...actual, getInvoiceAging: getInvoiceAgingMock };
});

const agingResult: AgingResult = {
  buckets: { "0-30": 1250, "31-60": 0, "61-90": 0, "90+": 0 },
  total: 1,
  position: {
    basisUsed: "due",
    totalOpenAmount: 1250,
    totalOpenCount: 1,
    overdueAmount: 1250,
    overdueRatio: 100,
    overdueInvoiceCount: 1,
    notDueAmount: 0,
    notDueInvoiceCount: 0,
    over90Amount: 0,
    over90ShareOfOverdue: 0,
    buckets: { "0-30": 1250, "31-60": 0, "61-90": 0, "90+": 0 },
    dataQualityExcludedAmount: 0,
    dataQualityExcludedInvoiceCount: 0
  },
  rows: [
    {
      invoiceId: "invoice-1",
      invoiceNo: "INV-2026-001",
      customerId: "customer-1",
      customerName: "测试客户",
      contractId: "contract-1",
      contractNo: "HT-2026-001",
      ownerUserId: "owner-1",
      ownerName: "测试业务员",
      daysOverdue: 15,
      remaining: 1250,
      bucket: "0-30",
      status: "ISSUED",
      basisUsed: "due"
    }
  ],
  summary: {
    totalReceivable: 1250,
    over90Amount: 0,
    over90Ratio: 0,
    largestInvoice: { invoiceId: "invoice-1", invoiceNo: "INV-2026-001", remaining: 1250 },
    customerCount: 1,
    ownerCount: 1,
    dataQualityExcludedAmount: 0,
    dataQualityExcludedInvoiceCount: 0
  },
  byCustomer: [],
  byOwner: [],
  pagination: { page: 1, pageSize: 5000, total: 1, totalPages: 1 },
  basisUsed: "due",
  dataQualityExcluded: { amount: 0, invoiceCount: 0, byCode: {} }
};

describe("账龄 Excel 导出", () => {
  beforeEach(() => {
    sessionHolder.actor = {
      id: "finance-1",
      employeeNo: "finance",
      name: "财务",
      email: "finance@example.com",
      roleCode: "FINANCE",
      permissions: []
    };
    getInvoiceAgingMock.mockReset();
    getInvoiceAgingMock.mockResolvedValue(agingResult);
  });

  it("保留账龄字段且不包含催收列", async () => {
    const response = await GET(new Request("http://localhost/api/statistics/export?type=aging&basis=due"));
    if (!response) throw new Error("expected aging export response");
    expect(response.status).toBe(200);

    const workbook = new ExcelJS.Workbook();
    const buffer = Buffer.from(await response.arrayBuffer());
    await workbook.xlsx.load(buffer as unknown as Parameters<ExcelJS.Workbook["xlsx"]["load"]>[0]);
    const worksheet = workbook.getWorksheet("Sheet1");
    expect(worksheet).toBeDefined();

    const headerRow = worksheet!.getRow(1);
    const headers = Array.from(
      { length: worksheet!.columnCount },
      (_, index) => String(headerRow.getCell(index + 1).text ?? "")
    );
    expect(headers).toEqual(["发票号", "客户", "合同号", "业务人员", "账龄段", "逾期天数", "剩余未收", "状态", "基准"]);
  });

  it("逐页汇总 205 条明细且每页保留相同筛选与全局排序", async () => {
    const allRows = Array.from({ length: 205 }, (_, index) => ({
      ...agingResult.rows[0]!,
      invoiceId: `invoice-${index + 1}`,
      invoiceNo: `INV-${String(index + 1).padStart(3, "0")}`,
      basisUsed: "issue" as const,
    }));
    getInvoiceAgingMock.mockImplementation(async (_user: SessionUser, query: { page?: number }) => {
      const page = query.page ?? 1;
      const rows = page === 1 ? allRows.slice(0, 200) : allRows.slice(200);
      return {
        ...agingResult,
        total: 205,
        rows,
        basisUsed: "issue",
        pagination: { page, pageSize: 200, total: 205, totalPages: 2 },
      };
    });

    const response = await GET(new Request(
      "http://localhost/api/statistics/export?type=aging&basis=issue&buckets=0-30,90%2B&minAmount=12.5&customerId=customer-1&ownerUserId=owner-1&contractId=contract-1",
    ));
    expect(response.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    const buffer = Buffer.from(await response.arrayBuffer());
    await workbook.xlsx.load(buffer as unknown as Parameters<ExcelJS.Workbook["xlsx"]["load"]>[0]);
    const worksheet = workbook.getWorksheet("Sheet1")!;
    const invoiceNumbers: string[] = [];
    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber > 1) invoiceNumbers.push(row.getCell(1).text);
    });
    expect(invoiceNumbers).toHaveLength(205);
    expect(new Set(invoiceNumbers).size).toBe(205);
    expect(invoiceNumbers[0]).toBe("INV-001");
    expect(invoiceNumbers[204]).toBe("INV-205");

    expect(getInvoiceAgingMock).toHaveBeenCalledTimes(2);
    for (const [index, call] of getInvoiceAgingMock.mock.calls.entries()) {
      expect(call[1]).toMatchObject({
        basis: "issue",
        customerId: "customer-1",
        ownerUserId: "owner-1",
        contractId: "contract-1",
        buckets: ["0-30", "90+"],
        minAmount: 12.5,
        page: index + 1,
        pageSize: 200,
      });
    }
  });
});
