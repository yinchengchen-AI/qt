import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import ExcelJS from "exceljs";

const mocks = vi.hoisted(() => ({
  dictFindMany: vi.fn(),
  txCreate: vi.fn(),
  txUpdate: vi.fn(),
  transaction: vi.fn(),
  customerGroupBy: vi.fn(),
  contractGroupBy: vi.fn(),
  employeeGroupBy: vi.fn(),
  audit: vi.fn(),
  requireSession: vi.fn(),
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    dictionary: { findMany: mocks.dictFindMany },
    customer: { groupBy: mocks.customerGroupBy },
    contract: { groupBy: mocks.contractGroupBy },
    employeeProfile: { groupBy: mocks.employeeGroupBy },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/server/audit", () => ({ audit: mocks.audit }));
vi.mock("@/server/auth/session", () => ({ requireSession: mocks.requireSession }));

import {
  parseDictImportBuffer,
  validateImportRows,
  previewDictImport,
  commitDictImport,
  buildDictExportBuffer,
  buildDictTemplateBuffer,
} from "@/server/services/admin/dictionary-import";
import { GET as exportGET } from "@/app/api/dictionaries/export/route";
import { GET as importTemplateGET } from "@/app/api/dictionaries/import-template/route";
import { POST as previewPOST } from "@/app/api/dictionaries/import/preview/route";
import { POST as commitPOST } from "@/app/api/dictionaries/import/commit/route";
import { ERROR_CODES } from "@/lib/types/errors";
import {
  ACTION,
  RESOURCE,
  _resetRuntimePermissionsForTests,
  setRuntimePermissions,
} from "@/lib/shared/permissions";
import type { SessionUser } from "@/lib/types/session";

const USER = { id: "u-admin", roleCode: "OPS", name: "管理员" } as unknown as SessionUser;
const EDITABLE_CATEGORY = "CUSTOMER_INDUSTRY";

async function buildXlsx(rows: unknown[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("导入数据");
  ws.addRow(["编码", "名称", "排序"]);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

beforeEach(() => {
  _resetRuntimePermissionsForTests();
  vi.clearAllMocks();
  setRuntimePermissions("OPS", [
    { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ, ACTION.CREATE, ACTION.UPDATE, ACTION.EXPORT] },
  ]);
  mocks.dictFindMany.mockReset().mockResolvedValue([]);
  mocks.txCreate.mockReset().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: `new-${args.data.code}`,
    ...args.data,
  }));
  mocks.txUpdate.mockReset().mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "upd-id",
    ...args.data,
  }));
  mocks.transaction.mockReset().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
    cb({ dictionary: { create: mocks.txCreate, update: mocks.txUpdate } }),
  );
  mocks.customerGroupBy.mockReset().mockResolvedValue([]);
  mocks.contractGroupBy.mockReset().mockResolvedValue([]);
  mocks.employeeGroupBy.mockReset().mockResolvedValue([]);
  mocks.audit.mockReset().mockResolvedValue({});
  mocks.requireSession.mockReset().mockResolvedValue(USER);
});

afterEach(() => {
  _resetRuntimePermissionsForTests();
});

describe("parseDictImportBuffer", () => {
  it("优先选『导入数据』Sheet，跳过表头、全空行与 sort 有值的幽灵行", async () => {
    const wb = new ExcelJS.Workbook();
    const other = wb.addWorksheet("其它Sheet");
    other.addRow(["X", "Y", 1]);
    const ws = wb.addWorksheet("导入数据");
    ws.addRow(["编码", "名称", "排序"]);
    ws.addRow(["A_1", "选项A", 1]);
    ws.addRow(["", "", null]);
    ws.addRow(["   ", "  ", 99]);
    ws.addRow(["B.2", "选项B", 0]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const rows = await parseDictImportBuffer(buf);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ code: "A_1", label: "选项A", sort: 1 });
    expect(rows[1]).toEqual({ code: "B.2", label: "选项B", sort: 0 });
  });

  it("无『导入数据』时回退第 1 个 Sheet，兼容富文本/超链接 text/公式 result，未填排序返回 undefined", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(["编码", "名称", "排序"]);
    ws.addRow([
      { richText: [{ text: "RIC" }, { text: "H_1" }] },
      { richText: [{ text: "富" }, { text: "文本名称" }] },
      null,
    ]);
    ws.addRow(["PLAIN_2", "公式排序", { formula: "1+2", result: 3 }]);
    ws.addRow(["PLAIN_3", { text: "文本对象名称", hyperlink: "https://example.com" }, ""]);
    ws.addRow(["PLAIN_4", "文本数字排序", "5"]);
    ws.addRow(["PLAIN_5", "坏排序", "abc"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const rows = await parseDictImportBuffer(buf);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ code: "RICH_1", label: "富文本名称", sort: undefined });
    expect(rows[1]).toEqual({ code: "PLAIN_2", label: "公式排序", sort: 3 });
    expect(rows[2]).toEqual({ code: "PLAIN_3", label: "文本对象名称", sort: undefined });
    expect(rows[3]).toEqual({ code: "PLAIN_4", label: "文本数字排序", sort: 5 });
    expect(rows[4]).toEqual({ code: "PLAIN_5", label: "坏排序", sort: "abc" });
  });

  it("超过 2000 行抛 400 VALIDATION_FAILED，恰好 2000 行通过", async () => {
    const over2001 = Array.from({ length: 2001 }, (_, i) => [`CODE_${i}`, `名称${i}`, i % 10]);
    await expect(parseDictImportBuffer(await buildXlsx(over2001))).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_FAILED,
      message: expect.stringContaining("2000"),
    });

    const exact2000 = Array.from({ length: 2000 }, (_, i) => [`CODE_${i}`, `名称${i}`, i % 10]);
    const rows = await parseDictImportBuffer(await buildXlsx(exact2000));
    expect(rows).toHaveLength(2000);
  });

  it("损坏的 xlsx 内容抛 400 VALIDATION_FAILED 而不是未处理异常", async () => {
    await expect(parseDictImportBuffer(Buffer.from("not an xlsx file"))).rejects.toMatchObject({
      status: 400,
      errorCode: ERROR_CODES.VALIDATION_FAILED,
    });
  });
});

describe("validateImportRows 纯函数", () => {
  it("点号编码允许、小写拒绝、label 必填、sort 越界拒绝且 create 默认 sort=0", () => {
    const r = validateImportRows(
      new Map([["EXIST_1", "旧名称"]]),
      [
        { code: "B.2", label: "正常点号编码" },
        { code: "lower_bad", label: "小写编码" },
        { code: "NO_LABEL", label: "" },
        { code: "BAD_SORT", label: "坏排序", sort: "abc" },
        { code: "OVER_SORT", label: "超上限", sort: 10000 },
        { code: "EXIST_1", label: "试图撞已有编码" },
        { code: "OK_SORT", label: "显式排序", sort: 8 },
      ],
      "createOnly",
    );

    expect(r.valid).toHaveLength(2);
    expect(r.invalid).toHaveLength(5);
    expect(r.valid[0]).toEqual({ rowNumber: 2, code: "B.2", label: "正常点号编码", sort: 0, action: "create" });
    expect(r.valid[1]).toEqual({ rowNumber: 8, code: "OK_SORT", label: "显式排序", sort: 8, action: "create" });
    expect(r.invalid.find((x) => x.code === "EXIST_1")?.error).toContain("已存在");
    expect(r.invalid.find((x) => x.code === "lower_bad")?.rowNumber).toBe(3);
    expect(r.invalid.find((x) => x.code === "BAD_SORT")?.error).toContain("排序");
    expect(r.invalid.every((x) => x.error.length > 0)).toBe(true);
  });

  it("文件内非空重复编码两次都判 invalid；空编码不误报重复", () => {
    const r = validateImportRows(
      new Map(),
      [
        { code: "DUP", label: "第一次" },
        { code: " DUP ", label: "第二次" },
        { code: "", label: "空1" },
        { code: "", label: "空2" },
      ],
      "createOnly",
    );
    const dups = r.invalid.filter((x) => x.code === "DUP");
    expect(dups).toHaveLength(2);
    expect(dups.every((x) => x.error.includes("文件内编码重复"))).toBe(true);
    const empties = r.invalid.filter((x) => x.code === "");
    expect(empties).toHaveLength(2);
    expect(empties.every((x) => !x.error.includes("重复"))).toBe(true);
  });

  it("upsertLabel 将已有编码转为 update 且记录 beforeLabel；未传 sort 不带 sort 字段", () => {
    const r = validateImportRows(
      new Map([["EXIST_1", "旧名称"]]),
      [
        { code: "DUP_UPSERT", label: "第一次" },
        { code: "DUP_UPSERT", label: "第二次" },
      ],
      "upsertLabel",
    );
    expect(r.valid).toHaveLength(0);
    expect(r.invalid).toHaveLength(2);
    expect(r.invalid.every((x) => x.error.includes("文件内编码重复"))).toBe(true);

    const single = validateImportRows(
      new Map([["EXIST_1", "旧名称"]]),
      [{ code: "EXIST_1", label: "新名称" }],
      "upsertLabel",
    );
    expect(single.valid).toHaveLength(1);
    expect(single.valid[0]).toMatchObject({ action: "update", beforeLabel: "旧名称", label: "新名称" });
    expect("sort" in single.valid[0]!).toBe(false);
  });

  it("upsertLabel 下已有编码但其它字段非法仍判 invalid", () => {
    const r = validateImportRows(
      new Map([["EXIST_1", "旧名称"]]),
      [{ code: "EXIST_1", label: "" }],
      "upsertLabel",
    );
    expect(r.valid).toHaveLength(0);
    expect(r.invalid).toHaveLength(1);
  });
});

describe("previewDictImport", () => {
  it("校验 CREATE 权限与可维护类目（非可维护类目抛 400）", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.UPDATE] }]);
    await expect(
      previewDictImport(USER, { category: EDITABLE_CATEGORY, buffer: Buffer.from(""), mode: "createOnly" }),
    ).rejects.toMatchObject({ status: 403 });

    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.CREATE] }]);
    await expect(
      previewDictImport(USER, { category: "CONTRACT_STATUS", buffer: Buffer.from(""), mode: "createOnly" }),
    ).rejects.toMatchObject({ status: 400, errorCode: ERROR_CODES.VALIDATION_FAILED });
  });

  it("合并 valid 与 invalid 并按 rowNumber 升序返回统一行结构与 summary", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([{ code: "EXIST_1", label: "旧名称" }]);
    const buffer = await buildXlsx([
      ["NEW_1", "新增项", 3],
      ["lower", "坏编码", 1],
      ["EXIST_1", "改名项", null],
    ]);
    const res = await previewDictImport(USER, { category: EDITABLE_CATEGORY, buffer, mode: "upsertLabel" });

    expect(res.summary).toEqual({ total: 3, createCount: 1, updateCount: 1, errorCount: 1 });
    expect(res.rows.map((r) => r.rowNumber)).toEqual([2, 3, 4]);
    expect(res.rows.map((r) => r.action)).toEqual(["create", "error", "update"]);
    expect(res.rows[2]).toMatchObject({ action: "update", code: "EXIST_1", beforeLabel: "旧名称" });
    expect(res.rows[1]).toMatchObject({ action: "error", code: "lower" });
    expect(res.rows[1]?.error).toBeTruthy();
  });
});

describe("commitDictImport", () => {
  it("空 rows、超 2000 行、非可维护类目均抛 400 且不写库", async () => {
    await expect(commitDictImport(USER, { category: EDITABLE_CATEGORY, mode: "createOnly", rows: [] })).rejects.toMatchObject({ status: 400 });
    const tooMany = Array.from({ length: 2001 }, (_, i) => ({ code: `C_${i}`, label: "x" }));
    await expect(
      commitDictImport(USER, { category: EDITABLE_CATEGORY, mode: "createOnly", rows: tooMany }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      commitDictImport(USER, {
        category: "CONTRACT_STATUS",
        mode: "createOnly",
        rows: [{ code: "DRAFT_X", label: "x" }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("混入错误行时整批 400 且 details.invalid 最多 20 条，create/update 与事务均未调用（不信任前端 action）", async () => {
    const rows = [
      { code: "GOOD_1", label: "正常", action: "update" },
      ...Array.from({ length: 25 }, (_, i) => ({ code: `bad_${i}`, label: `坏${i}` })),
    ] as Array<{ code: unknown; label: unknown; action?: string }>;

    let caught: unknown;
    try {
      await commitDictImport(USER, { category: EDITABLE_CATEGORY, mode: "createOnly", rows });
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({ status: 400, errorCode: ERROR_CODES.VALIDATION_FAILED });
    const details = (caught as { details?: { invalid?: unknown[] } }).details;
    expect(details?.invalid).toHaveLength(20);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("提交时重新查库：前端预览为新增但 DB 已存在同 code，createOnly 下整批拒绝", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([{ code: "RACE_1", label: "别人刚建的" }]);
    await expect(
      commitDictImport(USER, {
        category: EDITABLE_CATEGORY,
        mode: "createOnly",
        rows: [{ code: "RACE_1", label: "新增" }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("包含 update 行时额外要求 UPDATE 权限，无 UPDATE 权限拒绝且不写库", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.CREATE] }]);
    mocks.dictFindMany.mockResolvedValueOnce([{ code: "EXIST_1", label: "旧名称" }]);
    await expect(
      commitDictImport(USER, {
        category: EDITABLE_CATEGORY,
        mode: "upsertLabel",
        rows: [{ code: "EXIST_1", label: "新名称" }],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.txUpdate).not.toHaveBeenCalled();
  });

  it("正常 create + update 事务参数正确：upsertLabel 未填排序时已有 sort 不被改成 0", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { code: "KEEP_SORT", label: "旧名称1" },
      { code: "SET_SORT", label: "旧名称2" },
    ]);
    const res = await commitDictImport(USER, {
      category: EDITABLE_CATEGORY,
      mode: "upsertLabel",
      rows: [
        { code: "NEW_ITEM", label: "新增项" },
        { code: "KEEP_SORT", label: "只改名", sort: undefined },
        { code: "SET_SORT", label: "改名并改排序", sort: 42 },
      ],
    });

    expect(res).toEqual({ created: 1, updated: 2 });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.txCreate).toHaveBeenCalledTimes(1);
    expect(mocks.txCreate).toHaveBeenCalledWith({
      data: { category: EDITABLE_CATEGORY, code: "NEW_ITEM", label: "新增项", sort: 0, isActive: true },
    });
    expect(mocks.txUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.txUpdate).toHaveBeenNthCalledWith(1, {
      where: { category_code: { category: EDITABLE_CATEGORY, code: "KEEP_SORT" } },
      data: { label: "只改名" },
    });
    expect(mocks.txUpdate).toHaveBeenNthCalledWith(2, {
      where: { category_code: { category: EDITABLE_CATEGORY, code: "SET_SORT" } },
      data: { label: "改名并改排序", sort: 42 },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ dictionary: expect.any(Object) }),
      expect.objectContaining({
        actorId: USER.id,
        action: "DICT_IMPORT",
        entity: "Dictionary",
        entityId: EDITABLE_CATEGORY,
        after: expect.objectContaining({
          category: EDITABLE_CATEGORY,
          mode: "upsertLabel",
          created: 1,
          updated: 2,
          changes: expect.any(Array),
        }),
      }),
    );
  });
});

describe("导出与模板", () => {
  it("buildDictExportBuffer 仅认 SYSTEM_CONFIG.EXPORT，导出全部字段与业务引用数", async () => {
    setRuntimePermissions("OPS", [{ resource: RESOURCE.DICTIONARY, actions: [ACTION.EXPORT] }]);
    await expect(buildDictExportBuffer(USER, EDITABLE_CATEGORY)).rejects.toMatchObject({ status: 403 });

    setRuntimePermissions("OPS", [{ resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.EXPORT] }]);
    mocks.dictFindMany.mockResolvedValueOnce([
      { code: "CHEM", label: "化工", sort: 1, isActive: true, updatedAt: new Date("2026-12-01T08:00:00Z") },
      { code: "OLD", label: "停用项", sort: 5, isActive: false, updatedAt: new Date("2026-12-02T08:00:00Z") },
    ]);
    mocks.customerGroupBy.mockResolvedValueOnce([{ industry: "CHEM", _count: { _all: 4 } }]);

    const { buffer, fileName } = await buildDictExportBuffer(USER, EDITABLE_CATEGORY);
    expect(fileName).toMatch(/^数据字典_客户行业_\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(mocks.dictFindMany).toHaveBeenCalledWith({
      where: { category: EDITABLE_CATEGORY },
      orderBy: [{ sort: "asc" }, { code: "asc" }],
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual(["编码", "名称", "排序", "状态", "业务引用数", "最近更新时间"]);
    expect((ws.getRow(2).values as unknown[]).slice(1)).toEqual(["CHEM", "化工", 1, "启用", 4, expect.any(String)]);
    expect((ws.getRow(3).values as unknown[]).slice(1)).toEqual(["OLD", "停用项", 5, "停用", 0, expect.any(String)]);
  });

  it("buildDictExportBuffer 非可维护类目引用数显示 — 且不查业务引用", async () => {
    mocks.dictFindMany.mockResolvedValueOnce([
      { code: "DRAFT", label: "草稿", sort: 0, isActive: true, updatedAt: new Date("2026-12-01T08:00:00Z") },
    ]);
    const { buffer } = await buildDictExportBuffer(USER, "CONTRACT_STATUS");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    expect((wb.worksheets[0]!.getRow(2).values as unknown[]).slice(1)).toEqual(["DRAFT", "草稿", 0, "启用", "—", expect.any(String)]);
    expect(mocks.contractGroupBy).not.toHaveBeenCalled();
  });

  it("buildDictTemplateBuffer 生成『导入数据』仅表头（加粗、列宽 24/30/10）与『填写说明』两个 Sheet", async () => {
    const buffer = await buildDictTemplateBuffer(USER, EDITABLE_CATEGORY);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);

    expect(wb.worksheets).toHaveLength(2);
    const ws1 = wb.getWorksheet("导入数据")!;
    expect(ws1).toBeDefined();
    expect(ws1.actualRowCount).toBe(1);
    expect((ws1.getRow(1).values as unknown[]).slice(1)).toEqual(["编码", "名称", "排序"]);
    expect(ws1.getRow(1).font?.bold).toBe(true);
    expect(ws1.getColumn(1).width).toBe(24);
    expect(ws1.getColumn(2).width).toBe(30);
    expect(ws1.getColumn(3).width).toBe(10);

    const ws2 = wb.getWorksheet("填写说明")!;
    expect(ws2).toBeDefined();
    const allText = JSON.stringify(ws2.model);
    expect(allText).toContain("40");
    expect(allText).toContain("DEMO_A");
  });
});

describe("字典导入导出 4 个路由", () => {
  it("GET export 与 import-template 校验 category 并返回带中文文件名的 xlsx 流", async () => {
    const bad = await exportGET(new Request("http://localhost/api/dictionaries/export"));
    expect(bad.status).toBe(400);

    mocks.dictFindMany.mockResolvedValueOnce([
      { code: "CHEM", label: "化工", sort: 1, isActive: true, updatedAt: new Date("2026-12-01T08:00:00Z") },
    ]);
    const okRes = await exportGET(new Request("http://localhost/api/dictionaries/export?category=CUSTOMER_INDUSTRY"));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Content-Type")).toContain("spreadsheetml.sheet");
    expect(okRes.headers.get("Content-Disposition")).toContain("filename*=UTF-8''");
    const buf = Buffer.from(await okRes.arrayBuffer());
    expect(buf.byteLength).toBeGreaterThan(0);

    const tplRes = await importTemplateGET(
      new Request("http://localhost/api/dictionaries/import-template?category=CUSTOMER_INDUSTRY"),
    );
    expect(tplRes.status).toBe(200);
    expect(tplRes.headers.get("Content-Disposition")).toContain(encodeURIComponent("字典导入模板_CUSTOMER_INDUSTRY.xlsx"));
  });

  it("POST import/preview 校验 file 类型/后缀/大小与 category", async () => {
    const buildFormReq = (form: FormData) =>
      new Request("http://localhost/api/dictionaries/import/preview", { method: "POST", body: form });

    const noFile = new FormData();
    noFile.set("category", EDITABLE_CATEGORY);
    expect((await previewPOST(buildFormReq(noFile))).status).toBe(400);

    const csvForm = new FormData();
    csvForm.set("category", EDITABLE_CATEGORY);
    csvForm.set("file", new File(["a,b"], "dict.csv"));
    expect((await previewPOST(buildFormReq(csvForm))).status).toBe(400);

    const bigForm = new FormData();
    bigForm.set("category", EDITABLE_CATEGORY);
    bigForm.set("file", new File([new Uint8Array(2 * 1024 * 1024 + 1)], "big.xlsx"));
    expect((await previewPOST(buildFormReq(bigForm))).status).toBe(400);

    const noCatForm = new FormData();
    noCatForm.set("file", new File([new Uint8Array(await buildXlsx([["A_1", "甲", 1]]))], "ok.xlsx"));
    expect((await previewPOST(buildFormReq(noCatForm))).status).toBe(400);

    const goodForm = new FormData();
    goodForm.set("category", EDITABLE_CATEGORY);
    goodForm.set("mode", "upsertLabel");
    goodForm.set("file", new File([new Uint8Array(await buildXlsx([["A_1", "甲", 1]]))], "ok.xlsx"));
    const res = await previewPOST(buildFormReq(goodForm));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.code).toBe(0);
    expect(json.data.summary).toEqual({ total: 1, createCount: 1, updateCount: 0, errorCount: 0 });
  });

  it("POST import/commit 用 zod strip 前端 action 并返回导入计数", async () => {
    const bad = await commitPOST(
      new Request("http://localhost/api/dictionaries/import/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category: EDITABLE_CATEGORY, rows: [] }),
      }),
    );
    expect(bad.status).toBe(400);

    const okRes = await commitPOST(
      new Request("http://localhost/api/dictionaries/import/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: EDITABLE_CATEGORY,
          rows: [{ code: "A_1", label: "甲", action: "update", error: "伪造", rowNumber: 99 }],
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ code: 0, data: { created: 1, updated: 0 } });
    expect(mocks.txCreate).toHaveBeenCalledTimes(1);
    expect(mocks.txUpdate).not.toHaveBeenCalled();
  });
});
