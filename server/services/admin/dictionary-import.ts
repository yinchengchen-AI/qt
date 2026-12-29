// 字典 Excel 导入（预检/事务提交）、导出与导入模板下载
// - 导入独立成模块，避免 dictionary.ts 膨胀
// - 预检与提交共用 validateImportRows 纯函数；提交时重查 DB 重算 action，绝不信任前端预览结果
import ExcelJS from "exceljs";
import { z } from "zod";
import { prisma } from "@/server/db/prisma";
import { audit } from "@/server/audit";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { ACTION } from "@/lib/shared/permissions";
import { dictCreateSchema } from "@/lib/validators/dictionary";
import { getDictSpec, isDictEditable } from "@/lib/dictionary/registry";
import { formatDate, formatDateTime } from "@/lib/shared/format";
import { exportToXlsx, type ExcelColumn } from "@/server/services/export/excel";
import { countUsagesByCode, requireDictManage } from "./dictionary";

export type ImportMode = "createOnly" | "upsertLabel";

export type ImportRowInput = {
  code: unknown;
  label: unknown;
  sort?: unknown;
};

export type ValidatedImportRow = {
  rowNumber: number;
  code: string;
  label: string;
  /** create 恒有值（未填默认 0）；update 仅在显式提供合法排序时携带，避免把已有排序冲成 0 */
  sort?: number;
  action: "create" | "update";
  beforeLabel?: string;
};

export type InvalidImportRow = {
  rowNumber: number;
  code: string;
  label: string;
  sort: number;
  error: string;
};

/** 预检返回给前端的统一行结构，前端可直接把 { code, label, sort } 回传给 commit */
export type PreviewImportRow = {
  rowNumber: number;
  code: string;
  label: string;
  sort?: number;
  action: "create" | "update" | "error";
  beforeLabel?: string;
  error?: string;
};

export type PreviewDictImportResult = {
  summary: {
    total: number;
    createCount: number;
    updateCount: number;
    errorCount: number;
  };
  rows: PreviewImportRow[];
};

const MAX_IMPORT_ROWS = 2000;
const codeSchema = dictCreateSchema.shape.code;
const labelSchema = dictCreateSchema.shape.label;
const sortSchema = z.number().int().min(0).max(9999);

function assertImportableCategory(category: string): void {
  if (!isDictEditable(category)) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `类目 ${category} 由系统控制或已归档，不可导入字典项`,
      400,
    );
  }
}

/** 提取 ExcelJS 单元格文本：兼容富文本 richText、超链接 text、公式 result 与普通原始值 */
function cellToText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray((v as { richText?: unknown }).richText)) {
      return (v as { richText: Array<{ text?: unknown }> }).richText
        .map((part) => (part && typeof part.text === "string" ? part.text : ""))
        .join("");
    }
    if ("result" in v) {
      return cellToText((v as { result?: unknown }).result);
    }
    if ("text" in v) {
      return cellToText((v as { text?: unknown }).text);
    }
  }
  return "";
}

/**
 * 解析排序列：空值/空串返回 undefined；数字与数字文本转 number；
 * 非数字保留原始值交给后续 schema 报错，不静默吞成 0。
 */
function parseCellSort(raw: unknown): unknown {
  if (raw === null || raw === undefined) return undefined;
  const text = cellToText(raw).trim();
  if (!text) return undefined;
  if (typeof raw === "number") return raw;
  const n = Number(text);
  return Number.isFinite(n) ? n : text;
}

export async function parseDictImportBuffer(buf: Buffer): Promise<ImportRowInput[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "Excel 文件解析失败，请上传有效的 .xlsx 文件", 400);
  }

  const ws = wb.getWorksheet("导入数据") ?? wb.worksheets[0];
  if (!ws) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "Excel 文件为空（缺少工作表）", 400);
  }

  const inputs: ImportRowInput[] = [];
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return; // 跳过表头
    const code = cellToText(row.getCell(1).value).trim();
    const label = cellToText(row.getCell(2).value).trim();
    // code 与 label 均空即视为空行跳过（即使残留排序值或格式也不产生幽灵行）
    if (!code && !label) return;
    inputs.push({ code, label, sort: parseCellSort(row.getCell(3).value) });
  });

  if (inputs.length > MAX_IMPORT_ROWS) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "单次最多导入 2000 行", 400);
  }
  return inputs;
}

function toTrimmedString(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (v === null || v === undefined) return "";
  return String(v).trim();
}

function normalizeSort(input: unknown): { provided: boolean; value?: number; error?: string } {
  if (input === undefined || input === null) return { provided: false };
  if (typeof input === "string" && input.trim() === "") return { provided: false };
  const parsed = sortSchema.safeParse(input);
  if (!parsed.success) return { provided: true, error: "排序须为 0～9999 的整数" };
  return { provided: true, value: parsed.data };
}

export function validateImportRows(
  existingByCode: Map<string, string>,
  inputs: ImportRowInput[],
  mode: ImportMode,
): { valid: ValidatedImportRow[]; invalid: InvalidImportRow[] } {
  // 预统计非空 code 出现次数，保证文件内重复编码的两行都判 invalid
  const codeCounts = new Map<string, number>();
  for (const input of inputs) {
    const c = toTrimmedString(input.code);
    if (!c) continue;
    codeCounts.set(c, (codeCounts.get(c) ?? 0) + 1);
  }

  const valid: ValidatedImportRow[] = [];
  const invalid: InvalidImportRow[] = [];

  inputs.forEach((input, index) => {
    const rowNumber = index + 2; // 第 1 行为表头，数据从 Excel 第 2 行开始
    const code = toTrimmedString(input.code);
    const label = toTrimmedString(input.label);
    const sort = normalizeSort(input.sort);
    const errors: string[] = [];

    if (!code) {
      errors.push("编码必填");
    } else {
      const codeRes = codeSchema.safeParse(code);
      if (!codeRes.success) {
        for (const issue of codeRes.error.issues) {
          errors.push(issue.code === "too_big" ? "编码最长 40 个字符" : issue.message);
        }
      }
    }

    if (!label) {
      errors.push("名称必填");
    } else {
      const labelRes = labelSchema.safeParse(label);
      if (!labelRes.success) {
        for (const issue of labelRes.error.issues) {
          errors.push(issue.code === "too_big" ? "名称最长 80 个字符" : issue.message);
        }
      }
    }

    if (sort.error) errors.push(sort.error);

    if (code && (codeCounts.get(code) ?? 0) > 1) {
      errors.push("文件内编码重复");
    }

    const exists = code !== "" && existingByCode.has(code);
    if (exists && mode === "createOnly") {
      errors.push("编码已存在");
    }

    if (errors.length > 0) {
      const displaySort =
        typeof input.sort === "number" && Number.isFinite(input.sort)
          ? input.sort
          : sort.value ?? 0;
      invalid.push({
        rowNumber,
        code,
        label,
        sort: displaySort,
        error: [...new Set(errors)].join("；"),
      });
      return;
    }

    if (exists) {
      valid.push({
        rowNumber,
        code,
        label,
        action: "update",
        beforeLabel: existingByCode.get(code) ?? "",
        ...(sort.provided && sort.value !== undefined ? { sort: sort.value } : {}),
      });
    } else {
      valid.push({
        rowNumber,
        code,
        label,
        action: "create",
        sort: sort.value ?? 0,
      });
    }
  });

  return { valid, invalid };
}

async function loadExistingByCode(category: string): Promise<Map<string, string>> {
  const rows = await prisma.dictionary.findMany({
    where: { category },
    select: { code: true, label: true },
  });
  return new Map(rows.map((r) => [r.code, r.label]));
}

export async function previewDictImport(
  user: SessionUser,
  params: { category: string; buffer: Buffer; mode: ImportMode },
): Promise<PreviewDictImportResult> {
  await requireDictManage(user, ACTION.CREATE);
  assertImportableCategory(params.category);

  const mode: ImportMode = params.mode === "upsertLabel" ? "upsertLabel" : "createOnly";
  const inputs = await parseDictImportBuffer(params.buffer);
  const existingByCode = await loadExistingByCode(params.category);
  const { valid, invalid } = validateImportRows(existingByCode, inputs, mode);

  const rows: PreviewImportRow[] = [
    ...valid.map((r) => ({
      rowNumber: r.rowNumber,
      code: r.code,
      label: r.label,
      ...(r.sort !== undefined ? { sort: r.sort } : {}),
      action: r.action,
      ...(r.beforeLabel !== undefined ? { beforeLabel: r.beforeLabel } : {}),
    })),
    ...invalid.map((r) => ({
      rowNumber: r.rowNumber,
      code: r.code,
      label: r.label,
      sort: r.sort,
      action: "error" as const,
      error: r.error,
    })),
  ].sort((a, b) => a.rowNumber - b.rowNumber);

  const createCount = valid.filter((r) => r.action === "create").length;
  const updateCount = valid.filter((r) => r.action === "update").length;
  return {
    summary: {
      total: rows.length,
      createCount,
      updateCount,
      errorCount: invalid.length,
    },
    rows,
  };
}

export async function commitDictImport(
  user: SessionUser,
  params: { category: string; mode: ImportMode; rows: ImportRowInput[] },
): Promise<{ created: number; updated: number }> {
  await requireDictManage(user, ACTION.CREATE);
  assertImportableCategory(params.category);

  if (!Array.isArray(params.rows) || params.rows.length === 0 || params.rows.length > MAX_IMPORT_ROWS) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "导入行数须为 1～2000 行", 400);
  }

  const mode: ImportMode = params.mode === "upsertLabel" ? "upsertLabel" : "createOnly";
  // 只取业务字段，丢弃前端可能携带的 action / error / rowNumber / beforeLabel
  const inputs: ImportRowInput[] = params.rows.map((r) => ({
    code: r?.code,
    label: r?.label,
    sort: r?.sort,
  }));

  const existingByCode = await loadExistingByCode(params.category);
  const { valid, invalid } = validateImportRows(existingByCode, inputs, mode);
  if (invalid.length > 0) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `存在 ${invalid.length} 行错误数据，请修正后重新导入`,
      400,
      { invalid: invalid.slice(0, 20) },
    );
  }

  if (valid.some((r) => r.action === "update")) {
    await requireDictManage(user, ACTION.UPDATE);
  }

  const changes = valid.slice(0, 200).map((r) =>
    r.action === "create"
      ? { action: "create", code: r.code, label: r.label, sort: r.sort ?? 0 }
      : {
          action: "update",
          code: r.code,
          beforeLabel: r.beforeLabel,
          label: r.label,
          ...(r.sort !== undefined ? { sort: r.sort } : {}),
        },
  );

  return prisma.$transaction(async (tx) => {
    let created = 0;
    let updated = 0;
    for (const row of valid) {
      if (row.action === "create") {
        await tx.dictionary.create({
          data: {
            category: params.category,
            code: row.code,
            label: row.label,
            sort: row.sort ?? 0,
            isActive: true,
          },
        });
        created += 1;
      } else {
        await tx.dictionary.update({
          where: { category_code: { category: params.category, code: row.code } },
          data: {
            label: row.label,
            ...(row.sort !== undefined ? { sort: row.sort } : {}),
          },
        });
        updated += 1;
      }
    }

    await audit(tx, {
      actorId: user.id,
      action: "DICT_IMPORT",
      entity: "Dictionary",
      entityId: params.category,
      after: {
        category: params.category,
        mode,
        created,
        updated,
        changes,
      },
    });

    return { created, updated };
  });
}

type DictExportRow = {
  code: string;
  label: string;
  sort: number;
  status: string;
  usageCount: number | string;
  updatedAt: string;
};

export async function buildDictExportBuffer(
  user: SessionUser,
  category: string,
): Promise<{ buffer: Buffer; fileName: string }> {
  await requireDictManage(user, ACTION.EXPORT);

  const rows = await prisma.dictionary.findMany({
    where: { category },
    orderBy: [{ sort: "asc" }, { code: "asc" }],
  });
  const editable = isDictEditable(category);
  const counts = editable ? await countUsagesByCode(category, rows.map((r) => r.code)) : {};

  const data: DictExportRow[] = rows.map((r) => ({
    code: r.code,
    label: r.label,
    sort: r.sort,
    status: r.isActive ? "启用" : "停用",
    usageCount: editable ? (counts[r.code] ?? 0) : "—",
    updatedAt: formatDateTime(r.updatedAt),
  }));

  const columns: ExcelColumn<DictExportRow>[] = [
    { header: "编码", key: "code", width: 24 },
    { header: "名称", key: "label", width: 30 },
    { header: "排序", key: "sort", width: 10 },
    { header: "状态", key: "status", width: 10 },
    { header: "业务引用数", key: "usageCount", width: 12 },
    { header: "最近更新时间", key: "updatedAt", width: 22 },
  ];
  const buffer = await exportToXlsx(data, columns);
  const label = getDictSpec(category)?.label ?? category;
  return { buffer, fileName: `数据字典_${label}_${formatDate(new Date())}.xlsx` };
}

export async function buildDictTemplateBuffer(
  user: SessionUser,
  _category: string,
): Promise<Buffer> {
  await requireDictManage(user, ACTION.CREATE);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("导入数据");
  ws.columns = [
    { header: "编码", key: "code", width: 24 },
    { header: "名称", key: "label", width: 30 },
    { header: "排序", key: "sort", width: 10 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).alignment = { vertical: "middle", horizontal: "left" };

  const guide = wb.addWorksheet("填写说明");
  guide.columns = [
    { header: "项目", key: "item", width: 26 },
    { header: "说明", key: "desc", width: 86 },
  ];
  guide.getRow(1).font = { bold: true };
  const rows: Array<[string, string]> = [
    ["Sheet 与表头", "请只在『导入数据』Sheet 填写数据，保留第 1 行表头（编码/名称/排序）不变，数据从第 2 行开始；本说明页仅作参考"],
    ["编码规则", "必填，以大写字母开头，仅含大写字母/数字/下划线/点，最长 40 字符（如 DEMO_A、SERVICE.01）"],
    ["名称规则", "必填，中文或文本名称，最长 80 字"],
    ["排序规则", "选填，0～9999 的整数；新增时不填默认 0，『新增并更新名称』模式下已有编码不填排序则保留原排序"],
    ["文件限制", "单次最多导入 2000 行、文件不超过 2MB；仅支持 .xlsx 格式"],
    ["导入模式：仅新增", "createOnly：文件中或库内已存在的编码均报错；任一行错误整批不导入"],
    ["导入模式：新增并更新名称", "upsertLabel：新编码执行新增（默认启用），已有编码更新名称（及显式填写的排序），不改变启用状态"],
    ["示例编码", "DEMO_A"],
    ["示例名称", "示例选项"],
    ["示例排序", "1（也可留空）"],
  ];
  for (const r of rows) guide.addRow(r);
  guide.getColumn(2).alignment = { wrapText: true, vertical: "top" };

  return Buffer.from(await wb.xlsx.writeBuffer());
}
