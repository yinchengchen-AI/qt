import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getPdf } from "@/app/api/statistics/annual-summary/pdf/route";
import { GET as getExcel } from "@/app/api/statistics/annual-summary/export/route";
import { getAnnualSummary } from "@/server/services/statistics/annual-summary";
import {
  getAnnualContractDetails,
  getAnnualInvoiceDetails,
  getAnnualPaymentDetails
} from "@/server/services/statistics/annual-summary-details";
import {
  ROLE_PERMISSIONS,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions
} from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";
import { annualSummaryFixture } from "@/tests/fixtures/annual-summary";

const holder = vi.hoisted(() => ({ actor: null as SessionUser | null }));
vi.mock("@/server/auth/session", () => ({ requireSession: async () => holder.actor! }));
vi.mock("@/server/services/statistics/annual-summary", () => ({ getAnnualSummary: vi.fn() }));
vi.mock("@/server/services/statistics/annual-summary-details", () => ({
  getAnnualContractDetails: vi.fn(),
  getAnnualInvoiceDetails: vi.fn(),
  getAnnualPaymentDetails: vi.fn()
}));

const actor = (roleCode: SessionUser["roleCode"]): SessionUser => ({
  id: roleCode.toLowerCase(),
  name: roleCode,
  employeeNo: roleCode,
  email: `${roleCode}@example.com`,
  roleCode,
  permissions: []
});

beforeEach(() => {
  holder.actor = actor("ADMIN");
  _resetRuntimePermissionsForTests();
  vi.mocked(getAnnualSummary).mockReset();
  vi.mocked(getAnnualSummary).mockImplementation(async (user) =>
    annualSummaryFixture(2026, user.roleCode === "SALES" || user.roleCode === "EXPERT" ? "PERSONAL" : "COMPANY")
  );
  vi.mocked(getAnnualContractDetails).mockResolvedValue({
    rows: [{
      id: "contract-1",
      contractNo: "HT-001",
      customerName: "客户甲",
      serviceType: "OTHER",
      ownerName: "负责人甲",
      signerName: "签约人甲",
      signDate: "2026-01-15T00:00:00.000Z",
      amount: 1000
    }],
    totalCount: 2,
    totalAmount: 1000,
    truncated: true
  });
  vi.mocked(getAnnualInvoiceDetails).mockResolvedValue({
    rows: [{
      id: "invoice-1",
      invoiceNo: "INV-001",
      customerName: "客户甲",
      contractNo: "HT-001",
      ownerName: "负责人甲",
      status: "ISSUED",
      actualIssueDate: "2026-02-15T00:00:00.000Z",
      amount: 600
    }],
    totalCount: 3,
    totalAmount: 600,
    truncated: true
  });
  vi.mocked(getAnnualPaymentDetails).mockResolvedValue({
    rows: [{
      id: "payment-1",
      paymentNo: "PAY-001",
      customerName: "客户甲",
      contractNo: "HT-001",
      invoiceId: null,
      invoiceNo: null,
      ownerName: "负责人甲",
      status: "CONFIRMED",
      receivedAt: "2026-03-15T00:00:00.000Z",
      amount: 300
    }],
    totalCount: 2,
    totalAmount: 300,
    truncated: true
  });
});

afterEach(() => _resetRuntimePermissionsForTests());

describe("年度 PDF / Excel", () => {
  it("PDF 包含年度、范围、同比和完整调节口径", async () => {
    const response = await getPdf(new Request("http://localhost/api/statistics/annual-summary/pdf?year=2026"));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("2026年度业绩总结");
    expect(html).toContain("全公司业绩");
    expect(html).toContain("年度总览与同比");
    expect(html).toContain("完整合计");
    expect(html).toContain("本报告基于当前业务记录回算");
  });

  it("Excel 包含全部工作表，三类明细表尾使用全量总计", async () => {
    const response = await getExcel(new Request("http://localhost/api/statistics/annual-summary/export?year=2026"));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(expect.arrayContaining([
      "年度总览", "月度趋势", "员工业绩", "区域表现", "Top客户", "服务与续签", "逾期应收", "合同明细", "开票明细", "回款明细"
    ]));
    const contractSheet = workbook.getWorksheet("合同明细")!;
    const invoiceSheet = workbook.getWorksheet("开票明细")!;
    const paymentSheet = workbook.getWorksheet("回款明细")!;
    expect(contractSheet.getRow(contractSheet.rowCount).getCell(7).value).toBe(1000);
    expect(invoiceSheet.getRow(invoiceSheet.rowCount).getCell(7).value).toBe(600);
    expect(paymentSheet.getRow(paymentSheet.rowCount).getCell(8).value).toBe(300);
    expect(contractSheet.getRow(2).getCell(6).value).toBeInstanceOf(Date);
    expect(invoiceSheet.getRow(2).getCell(6).value).toBeInstanceOf(Date);
    expect(paymentSheet.getRow(2).getCell(7).value).toBeInstanceOf(Date);
    expect(contractSheet.getRow(contractSheet.rowCount).getCell(1).value).toContain("显示 1/2");
    expect(invoiceSheet.getRow(invoiceSheet.rowCount).getCell(1).value).toContain("显示 1/3");
    expect(paymentSheet.getRow(paymentSheet.rowCount).getCell(1).value).toContain("显示 1/2");
  });

  it("默认 SALES/OPS 导出为 403，FINANCE 可导出", async () => {
    holder.actor = actor("SALES");
    expect((await getPdf(new Request("http://localhost/api/statistics/annual-summary/pdf?year=2026"))).status).toBe(403);
    holder.actor = actor("OPS");
    expect((await getExcel(new Request("http://localhost/api/statistics/annual-summary/export?year=2026"))).status).toBe(403);
    holder.actor = actor("FINANCE");
    expect((await getPdf(new Request("http://localhost/api/statistics/annual-summary/pdf?year=2026"))).status).toBe(200);
  });

  it("动态授予 SALES EXPORT 后允许个人导出，仍使用当前用户 strict-owner 查询", async () => {
    holder.actor = actor("SALES");
    setRuntimePermissions("SALES", ROLE_PERMISSIONS.SALES.map((permission) =>
      permission.resource === "STATISTICS"
        ? { ...permission, actions: [...permission.actions, "EXPORT"] }
        : permission
    ));

    const response = await getExcel(new Request("http://localhost/api/statistics/annual-summary/export?year=2026"));
    expect(response.status).toBe(200);
    expect(getAnnualSummary).toHaveBeenCalledWith(holder.actor, 2026);
    expect(getAnnualContractDetails).toHaveBeenCalledWith(holder.actor, {
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2026-12-07T01:30:00.000Z")
    }, expect.any(Number));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    expect(workbook.getWorksheet("员工业绩")).toBeUndefined();
  });
});
