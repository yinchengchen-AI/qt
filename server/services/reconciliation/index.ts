// 银行流水导入 / 自动对账 Service
// 设计文档: docs/architecture/DESIGN-v3.md §对账中心

import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION, type Action } from "@/lib/shared/permissions";
import { Prisma } from "@prisma/client";
import { decodeStatementBuffer, getSourceRow } from "@/lib/reconciliation/statement-text";
import { parseBankTransactionDate } from "@/lib/reconciliation/parse-date";
import { buildBankImportTemplate } from "@/lib/reconciliation/template";
import { audit } from "@/server/audit";
import {
  assertInvoicePaidLimitInTx,
  collectSortedInvoiceIds,
  lockInvoicesSortedForUpdate,
} from "@/server/services/payment/allocation";
import {
  clearPaymentAllocationsAndSyncPlansInTx,
  syncPaymentPlansForInvoiceIdsInTx,
} from "@/server/services/payment/allocation-service";
import { emit } from "@/server/events/bus";
import { listAdminUserIds } from "@/server/events/bus";
import { runWithKickScope } from "@/server/notifications/kick-scope";
import { parseFlexibleBoundary } from "@/server/services/statistics/period";
import { isActivePaymentOccupancyConflict, isPrismaP2002, isRetryableSerializationError } from "./constraints";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import type { BankTransaction, Payment, Invoice, Contract, Customer } from "@prisma/client";
import type ExcelJS from "exceljs";

// =====================================================
// 类型定义
// =====================================================

export type BankTransactionWithRelations = BankTransaction & {
  payment?: (Payment & { invoice?: Invoice | null; contract?: Contract | null; customer?: Customer | null }) | null;
};

export type MatchCandidate = {
  payment: Payment & { invoice?: Invoice | null; contract?: Contract | null; customer?: Customer | null };
  score: number;
  reasons: string[];
};

export type ImportBatchResult = {
  batchId: string;
  total: number;
  success: number;
  skipped: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
  skippedRows: Array<{ row: number; message: string }>;
};

export type ReconciliationSummary = {
  unmatchedCount: number;
  suggestedCount: number;
  autoMatchedCount: number;
  confirmedCount: number;
  ignoredCount: number;
  discrepancyCount: number;
};

// =====================================================
// 权限检查
// =====================================================

function requireReconciliationPermission(user: SessionUser, action: Action): void {
  requirePermission(user.roleCode, RESOURCE.RECONCILIATION, action);
}

function requireFinanceOrAdmin(user: SessionUser): void {
  if (user.roleCode !== "FINANCE" && user.roleCode !== "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅财务或管理员可执行此操作", 403);
  }
}

// =====================================================
// 银行流水导入
// =====================================================

/**
 * 解析银行流水 Excel/CSV 数据
 * 支持标准格式: 交易日期 | 流水号 | 金额 | 对方户名 | 对方账号 | 摘要 | 用途
 */
export function parseBankTransactionRow(
  row: Record<string, unknown>,
  _rowIndex: number,
  options?: { accountNo?: string; currency?: string },
): {
  bankRefNo: string;
  transactionDate: Date;
  amount: number;
  amountText: string;
  direction: "IN" | "OUT";
  currency: string;
  accountNo: string;
  counterpartyName?: string;
  counterpartyAccount?: string;
  counterpartyBank?: string;
  summary?: string;
  purpose?: string;
} {
  const get = (key: string): string => {
    const v = row[key];
    return v != null ? String(v).trim() : "";
  };
  // 银行导出常见 "-" / "—" 占位符视为空金额单元格，但不作为借贷方向列读取
  const firstMoneyRaw = (keys: readonly string[]): unknown => {
    for (const k of keys) {
      const v = row[k];
      if (v == null) continue;
      const s = String(v).trim();
      if (s !== "" && s !== "-" && s !== "—") return v;
    }
    return undefined;
  };
  const firstRaw = (keys: readonly string[]): unknown => {
    for (const k of keys) {
      const v = row[k];
      if (v != null && String(v).trim() !== "") return v;
    }
    return undefined;
  };
  // 解析金额绝对值与正负号（支持千分位、货币符号、负数、括号负数）
  const parseMoneyToken = (rawVal: unknown, opts?: { allowZero?: boolean }): { value: number; amountText: string; negative: boolean } => {
    let s = String(rawVal ?? "").replace(/[,¥￥$\s]/g, "");
    let negative = false;
    if ((s.startsWith("(") && s.endsWith(")")) || (s.startsWith("（") && s.endsWith("）"))) {
      negative = true;
      s = s.slice(1, -1);
    } else if (s.startsWith("-")) {
      negative = true;
      s = s.slice(1);
    } else if (s.startsWith("+")) {
      s = s.slice(1);
    }
    if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(s)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `金额格式无效 "${String(rawVal)}"（须为最多 2 位小数）`, 400);
    }
    const dec = new Prisma.Decimal(s);
    if (dec.isZero()) {
      if (opts?.allowZero) return { value: 0, amountText: "0.00", negative: false };
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `金额必须大于 0 "${String(rawVal)}"`, 400);
    }
    // amountText 用 Decimal 固定 2 位规范化字符串供写库与去重键，绝不把超大金额先转 JS number 舍入
    return { value: Number(s), amountText: dec.toFixed(2), negative };
  };

  const bankRefNo = get("流水号") || get("银行流水号") || get("交易流水号") || get("refNo");
  const dateRaw = firstRaw(["交易日期", "日期", "transactionDate"]);
  const counterpartyName = get("对方户名") || get("对方名称") || get("counterpartyName");
  const counterpartyAccount = get("对方账号") || get("counterpartyAccount");
  const counterpartyBank = get("对方开户行") || get("counterpartyBank");
  const summary = get("摘要") || get("summary");
  const purpose = get("用途") || get("附言") || get("purpose");

  if (!bankRefNo) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "流水号不能为空", 400);
  }
  if (dateRaw === undefined) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "交易日期不能为空", 400);
  }

  let transactionDate: Date;
  try {
    transactionDate = parseBankTransactionDate(dateRaw);
  } catch (e) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, e instanceof Error ? e.message : "交易日期格式无效", 400);
  }

  const creditRaw = firstMoneyRaw(["贷方发生额", "收入金额", "贷方金额"]);
  const debitRaw = firstMoneyRaw(["借方发生额", "支出金额", "借方金额"]);
  const creditToken = creditRaw !== undefined ? parseMoneyToken(creditRaw, { allowZero: true }) : null;
  const debitToken = debitRaw !== undefined ? parseMoneyToken(debitRaw, { allowZero: true }) : null;
  const creditAmount = creditToken?.value ?? 0;
  const debitAmount = debitToken?.value ?? 0;
  if (creditAmount > 0 && debitAmount > 0) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "金额方向冲突：借贷发生额列不能同时非零", 400);
  }

  let colDir: "IN" | "OUT" | null = null;
  const dirRaw = firstRaw(["借贷方向", "借贷标志", "收付方向", "方向", "direction"]);
  if (dirRaw !== undefined) {
    const ds = String(dirRaw).trim();
    if (/^(贷|收|入|IN|CR|CREDIT)/i.test(ds)) colDir = "IN";
    else if (/^(借|付|出|支|OUT|DR|DEBIT)/i.test(ds)) colDir = "OUT";
    else throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `金额借贷方向无法识别 "${ds}"`, 400);
  }

  let baseAmountText: string;
  let baseDir: "IN" | "OUT";
  if (creditAmount > 0 || debitAmount > 0) {
    baseAmountText = creditAmount > 0 ? creditToken!.amountText : debitToken!.amountText;
    baseDir = creditAmount > 0 ? "IN" : "OUT";
  } else {
    const mainAmountRaw = firstMoneyRaw(["金额", "交易金额", "amount"]);
    if (mainAmountRaw === undefined) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "金额不能为空", 400);
    }
    const m = parseMoneyToken(mainAmountRaw);
    baseAmountText = m.amountText;
    baseDir = m.negative ? "OUT" : "IN";
  }

  const currency = (get("币种") || get("币别") || get("currency") || options?.currency?.trim() || "CNY").trim().toUpperCase();
  if (!/^[A-Z0-9]{3,10}$/.test(currency)) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `币种格式无效 "${currency}"（须为 3-10 位字母数字）`, 400);
  }
  const accountNo = options?.accountNo?.trim() || get("本方账号") || get("本方银行账号") || get("accountNo");

  return {
    bankRefNo,
    transactionDate,
    amount: Number(baseAmountText),
    amountText: baseAmountText,
    direction: colDir ?? baseDir,
    currency,
    accountNo,
    counterpartyName: counterpartyName || undefined,
    counterpartyAccount: counterpartyAccount || undefined,
    counterpartyBank: counterpartyBank || undefined,
    summary: summary || undefined,
    purpose: purpose || undefined,
  };
}

/**
 * 解析银行流水文件（.xlsx / .csv）为行记录数组。
 * 第一行必须是表头（流水号 / 交易日期 / 金额 / ...），列名兼容见 parseBankTransactionRow。
 * 单次导入上限 MAX_IMPORT_ROWS，防止超大文件把进程打爆。
 */
export const MAX_IMPORT_ROWS = 5000;

export async function parseStatementFile(
  buffer: Buffer,
  filename: string
): Promise<Array<Record<string, unknown>>> {
  const lower = filename.toLowerCase();

  let rows: Array<Record<string, unknown>>;
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const { parseDelimitedText } = await import("@/lib/reconciliation/statement-text");
    rows = parseDelimitedText(decodeStatementBuffer(buffer));
  } else if (lower.endsWith(".xlsx")) {
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    // exceljs d.ts 引用旧版 @types/node 的 Buffer, 与当前 Buffer 泛型不兼容, 按其实参类型收窄
    await wb.xlsx.load(buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const ws = wb.worksheets[0];
    if (!ws) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "Excel 文件中没有工作表", 400);
    }
    const headers: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (cell, col) => {
      headers[col - 1] = cellText(cell.value).trim();
    });
    rows = [];
    ws.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const r: Record<string, unknown> = {};
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const h = headers[col - 1];
        if (h) r[h] = cellText(cell.value);
      });
      if (Object.values(r).some((v) => String(v).trim() !== "")) {
        Object.defineProperty(r, "__sourceRow", { value: rowNumber, enumerable: false });
        rows.push(r);
      }
    });
  } else {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅支持 .xlsx / .csv / .txt 文件", 400);
  }

  if (rows.length === 0) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件中没有数据行（第一行须为表头）", 400);
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `单次最多导入 ${MAX_IMPORT_ROWS} 行`, 400);
  }
  return rows;
}

/** exceljs 单元格值 → 字符串（日期转 YYYY-MM-DD，富文本/公式取结果值） */
function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, "0");
    const d = String(value.getUTCDate()).padStart(2, "0");
    const hh = value.getUTCHours();
    const mm = value.getUTCMinutes();
    const ss = value.getUTCSeconds();
    if (hh !== 0 || mm !== 0 || ss !== 0) {
      return `${y}-${m}-${d} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    }
    return `${y}-${m}-${d}`;
  }
  if (typeof value === "object") {
    // 富文本 / 超链接 / 公式结果
    const v = value as { richText?: Array<{ text: string }>; text?: string; result?: unknown; hyperlink?: string };
    if (v.richText) return v.richText.map((t) => t.text).join("");
    if (v.result != null) return String(v.result);
    if (v.text != null) return String(v.text);
    return String(value);
  }
  return String(value);
}

/**
 * 批量导入银行流水
 */
export async function importBankTransactions(
  user: SessionUser,
  rows: Array<Record<string, unknown>>,
  options?: {
    accountNo?: string;
    sourceRowNumbers?: number[];
    fileName?: string;
    sourceType?: string;
  },
): Promise<ImportBatchResult> {
  requireReconciliationPermission(user, ACTION.CREATE);
  requireFinanceOrAdmin(user);
  if (rows.length === 0) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "至少导入一行数据", 400);
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `单次最多导入 ${MAX_IMPORT_ROWS} 行`, 400);
  }

  const batchId = `BATCH-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const errors: Array<{ row: number; message: string }> = [];
  const skippedRows: Array<{ row: number; message: string }> = [];
  let success = 0;

  // 先解析所有行，收集错误（优先使用源物理行号 / options.sourceRowNumbers）
  const parsedRows: Array<{ rowIndex: number; data: ReturnType<typeof parseBankTransactionRow> }> = [];
  for (let i = 0; i < rows.length; i++) {
    const srcOpt = options?.sourceRowNumbers?.[i];
    const rowIndex =
      typeof srcOpt === "number" && Number.isInteger(srcOpt) && srcOpt > 0
        ? srcOpt
        : getSourceRow(rows[i]!, i + 2);
    try {
      const data = parseBankTransactionRow(rows[i]!, rowIndex, { accountNo: options?.accountNo });
      parsedRows.push({ rowIndex, data });
    } catch (e) {
      errors.push({ row: rowIndex, message: e instanceof Error ? e.message : "解析失败" });
    }
  }

  // 去重: 同批次内同账号+流水号+日期+金额+方向+币种只保留第一条，其余明确记为跳过并保留真实源行号
  const uniqueRows: typeof parsedRows = [];
  const firstSeenRow = new Map<string, number>();
  for (const item of parsedRows) {
    const { rowIndex, data } = item;
    const key = `${data.accountNo}|${data.bankRefNo}|${data.transactionDate.toISOString()}|${data.amountText}|${data.direction}|${data.currency}`;
    const firstRow = firstSeenRow.get(key);
    if (firstRow !== undefined) {
      skippedRows.push({ row: rowIndex, message: `与第 ${firstRow} 行账号、流水号、日期、金额、方向重复，已跳过` });
      continue;
    }
    firstSeenRow.set(key, rowIndex);
    uniqueRows.push(item);
  }

  // 逐行插入：唯一冲突(P2002)记跳过；非 P2002 异常只向用户返回安全文案并服务端记日志
  for (const { rowIndex, data } of uniqueRows) {
    try {
      const { amountText, ...restData } = data;
      await prisma.bankTransaction.create({
        data: {
          ...restData,
          amount: new Prisma.Decimal(amountText),
          importBatchId: batchId,
          importedById: user.id,
        },
      });
      success++;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        skippedRows.push({ row: rowIndex, message: "相同账号、流水号、交易日期、金额、方向、币种的流水已存在，已跳过" });
        continue;
      }
      console.error("[reconciliation] bank tx insert failed", { batchId, rowIndex, error: e });
      errors.push({ row: rowIndex, message: "写入失败，请联系管理员查看服务端日志" });
    }
  }

  // 按原始 Excel 行号排序，方便对照源表逐行核对
  errors.sort((a, b) => a.row - b.row);
  skippedRows.sort((a, b) => a.row - b.row);

  const batchCounts = {
    fileName: options?.fileName ?? null,
    sourceType: options?.sourceType ?? (options?.fileName ? "FILE" : "PASTE"),
    accountNo: options?.accountNo?.trim() || null,
    totalRows: rows.length,
    successCount: success,
    skippedCount: skippedRows.length,
    failedCount: errors.length,
  };
  await prisma.$transaction(async (tx) => {
    await tx.bankImportBatch.upsert({
      where: { id: batchId },
      create: { id: batchId, importedById: user.id, ...batchCounts },
      update: batchCounts,
    });
    await audit(tx, {
      actorId: user.id,
      action: "RECONCILIATION_IMPORT",
      entity: "BankImportBatch",
      entityId: batchId,
      after: batchCounts,
    });
  });

  return {
    batchId,
    total: rows.length,
    success,
    skipped: skippedRows.length,
    failed: errors.length,
    errors,
    skippedRows,
  };
}

/** 下载银行流水导入模板（权限与导入一致） */
export async function getBankImportTemplate(user: SessionUser): Promise<Buffer> {
  requireReconciliationPermission(user, ACTION.CREATE);
  requireFinanceOrAdmin(user);
  return buildBankImportTemplate();
}

// =====================================================
// 自动匹配引擎
// =====================================================

/**
 * 计算两个字符串的相似度 (0-1)
 * 简化版: 基于公共子串 + 长度比
 */
function calculateSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const s1 = a.toLowerCase().replace(/\s/g, "");
  const s2 = b.toLowerCase().replace(/\s/g, "");
  if (s1 === s2) return 1;
  if ((s1.includes(s2) || s2.includes(s1)) && Math.min(s1.length, s2.length) >= 4) return 0.9;

  // 简单公共子串比例
  let common = 0;
  const minLen = Math.min(s1.length, s2.length);
  for (let i = 0; i < minLen; i++) {
    if (s1[i] === s2[i]) common++;
  }
  return common / Math.max(s1.length, s2.length);
}

/**
 * 从文本中提取关键标识（发票号/合同号模式）
 */
function extractIdentifiers(text: string): string[] {
  const patterns = [
    /QT-[A-Z]+-\d{4}-\d+/g, // 合同号模式 QT-HT-2026-0001
    /\d{20}/g,              // 20 位电子发票号
    /[A-Z]{2,}-\d+/g,       // 通用编号
  ];
  const results: string[] = [];
  for (const p of patterns) {
    const matches = text.match(p);
    if (matches) results.push(...matches);
  }
  return results;
}

/**
 * 为一条银行流水找候选 Payment
 */
async function findCandidatePayments(
  tx: BankTransaction,
  daysWindow: number = 7
): Promise<Array<Payment & { invoice?: Invoice | null; contract?: Contract | null; customer?: Customer | null }>> {
  const dateStart = new Date(tx.transactionDate.getTime() - daysWindow * 86_400_000);
  const dateEnd = new Date(tx.transactionDate.getTime() + daysWindow * 86_400_000);

  // 金额范围: ±10% 或 ±100元，取较大者
  const amountTolerance = Math.max(Number(tx.amount) * 0.1, 100);
  const amountMin = Number(tx.amount) - amountTolerance;
  const amountMax = Number(tx.amount) + amountTolerance;

  // 候选池总上限 200 但分池取配额，避免大量新系统计划按 receivedAt desc 把窗口内普通候选挤出池子：
  // 普通窗口池 150 + 系统 PLANNED 计划池 50（两池条件互补不重叠），再由调用方评分排序截断 Top N
  const baseClauses: Prisma.PaymentWhereInput[] = [
    { deletedAt: null, status: { in: ["PLANNED", "CONFIRMED"] } },
    { amount: { gte: new Prisma.Decimal(Math.max(amountMin, 0)), lte: new Prisma.Decimal(amountMax) } },
    { bankTransactions: { none: { deletedAt: null, matchStatus: { in: [...MATCHED_STATUSES] } } } },
  ];
  const normalWhere: Prisma.PaymentWhereInput = {
    AND: [
      ...baseClauses,
      { NOT: { origin: "SYSTEM_INVOICE_PLAN", status: "PLANNED" } },
      { receivedAt: { gte: dateStart, lte: dateEnd } },
    ],
  };
  const systemPlanWhere: Prisma.PaymentWhereInput = {
    AND: [...baseClauses, { origin: "SYSTEM_INVOICE_PLAN", status: "PLANNED" }],
  };
  const include = { invoice: true, contract: true, customer: true } as const;
  const [normalPool, systemPool] = await Promise.all([
    prisma.payment.findMany({ where: normalWhere, include, orderBy: { receivedAt: "desc" }, take: 150 }),
    prisma.payment.findMany({ where: systemPlanWhere, include, orderBy: { receivedAt: "desc" }, take: 50 }),
  ]);
  return [...normalPool, ...systemPool];
}

/**
 * 为候选 Payment 评分
 */
export function scoreCandidate(
  tx: BankTransaction,
  payment: Payment & { invoice?: Invoice | null; contract?: Contract | null; customer?: Customer | null }
): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  // 1. 金额匹配 (0-40 分) — Decimal 比较避免浮点边界误差
  const amountDiffDec = new Prisma.Decimal(tx.amount).minus(payment.amount).abs();
  if (amountDiffDec.isZero()) {
    score += 40;
    reasons.push("金额精确匹配");
  } else if (amountDiffDec.lte(MONEY_TOLERANCE)) {
    score += 38;
    reasons.push("金额匹配（容差±0.01）");
  } else if (amountDiffDec.lte(1)) {
    score += 25;
    reasons.push(`金额近似（差¥${amountDiffDec.toFixed(2)}）`);
  } else if (amountDiffDec.lte(10)) {
    score += 15;
    reasons.push(`金额接近（差¥${amountDiffDec.toFixed(2)}）`);
  } else {
    return { score: 0, reasons: ["金额差异过大"] };
  }

  // 2. 日期匹配 (0-20 分)
  const dateDiff = Math.abs(
    Math.floor((tx.transactionDate.getTime() - payment.receivedAt.getTime()) / 86400000)
  );
  if (dateDiff === 0) {
    score += 20;
    reasons.push("日期精确匹配");
  } else if (dateDiff <= 1) {
    score += 18;
    reasons.push("日期±1天");
  } else if (dateDiff <= 3) {
    score += 12;
    reasons.push(`日期±${dateDiff}天`);
  } else if (dateDiff <= 7) {
    score += 6;
    reasons.push(`日期±${dateDiff}天`);
  }

  // 3. 客户名称匹配 (0-25 分)
  const customerName = payment.customer?.name ?? payment.contract?.customerName ?? "";
  const nameSim = calculateSimilarity(tx.counterpartyName ?? "", customerName);
  if (nameSim >= 0.9) {
    score += 25;
    reasons.push("客户名称高度匹配");
  } else if (nameSim >= 0.7) {
    score += 18;
    reasons.push("客户名称相似");
  } else if (nameSim >= 0.5) {
    score += 10;
    reasons.push("客户名称部分匹配");
  } else if (nameSim >= 0.3) {
    score += 5;
    reasons.push("客户名称弱匹配");
  }

  // 4. 摘要关键词匹配 (0-15 分)
  const searchText = `${tx.summary ?? ""} ${tx.purpose ?? ""}`.toLowerCase();
  const identifiers = extractIdentifiers(searchText);
  let keywordScore = 0;

  if (payment.invoice?.invoiceNo) {
    const invNo = payment.invoice.invoiceNo.toLowerCase();
    if (searchText.includes(invNo) || identifiers.some((id) => invNo.includes(id))) {
      keywordScore += 15;
      reasons.push("摘要含发票号");
    }
  }
  if (payment.contract?.contractNo) {
    const contractNo = payment.contract.contractNo.toLowerCase();
    if (searchText.includes(contractNo) || identifiers.some((id) => contractNo.includes(id))) {
      keywordScore += 12;
      reasons.push("摘要含合同号");
    }
  }
  if (payment.paymentNo) {
    const paymentNo = payment.paymentNo.toLowerCase();
    if (searchText.includes(paymentNo)) {
      keywordScore += 10;
      reasons.push("摘要含回款单号");
    }
  }
  score += Math.min(keywordScore, 15);

  return { score, reasons };
}

const RECON_TX_RETRY = 3;

/** 对账写事务统一封装：每次尝试独立 runWithKickScope（回滚不推幽灵 kick），Serializable + P2034 重试，占用唯一冲突映射友好 422。 */
async function withReconciliationTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= RECON_TX_RETRY; attempt++) {
    try {
      return await runWithKickScope(() =>
        prisma.$transaction(work, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: 15_000,
        }),
      );
    } catch (e) {
      if (isPrismaP2002(e) && isActivePaymentOccupancyConflict(e)) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "该回款已关联其他银行流水，请先取消原匹配", 422);
      }
      if (isRetryableSerializationError(e)) {
        if (attempt < RECON_TX_RETRY) continue;
        throw new ApiError(ERROR_CODES.CONFLICT, "并发操作冲突，请稍后重试", 409);
      }
      throw e;
    }
  }
  throw new ApiError(ERROR_CODES.CONFLICT, "并发操作冲突，请稍后重试", 409);
}

/**
 * 自动匹配单条银行流水
 */
export async function autoMatchTransaction(
  user: SessionUser,
  transactionId: string
): Promise<{
  action: "AUTO_MATCHED" | "SUGGESTED" | "NO_MATCH";
  transaction: BankTransaction;
  candidates?: MatchCandidate[];
}> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);

  const tx = await prisma.bankTransaction.findFirst({
    where: { id: transactionId, deletedAt: null },
  });
  if (!tx) throw new ApiError(ERROR_CODES.NOT_FOUND, "银行流水不存在", 404);
  if (tx.matchStatus !== "UNMATCHED") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "该流水已被处理", 422);
  }
  if (tx.direction !== "IN") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "支出流水不支持自动匹配回款，可手动忽略", 422);
  }

  const candidates = await findCandidatePayments(tx);
  if (candidates.length === 0) {
    return { action: "NO_MATCH", transaction: tx };
  }

  // 评分
  const scored = candidates
    .map((p) => {
      const { score, reasons } = scoreCandidate(tx, p);
      return { payment: p, score, reasons };
    })
    .filter((c) => c.score >= 40)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { action: "NO_MATCH", transaction: tx };
  }

  const best = scored[0]!;
  const second = scored[1];

  // 高置信度: ≥80 分且领先第二名 ≥20 分
  if (best.score >= 80 && (!second || best.score - second.score >= 20)) {
    // 自动匹配：只把流水置 AUTO_MATCHED 占用 paymentId（不推进 Payment）；锁后重读回款复核状态，防与并发退款交错
    const updated = await withReconciliationTransaction(async (db) => {
      await db.$queryRaw`SELECT id FROM "BankTransaction" WHERE id = ${transactionId} AND "deletedAt" IS NULL FOR UPDATE`;
      const lockedBt = await db.bankTransaction.findFirst({ where: { id: transactionId, deletedAt: null } });
      if (!lockedBt || lockedBt.matchStatus !== "UNMATCHED" || lockedBt.direction !== "IN") {
        throw new ApiError(ERROR_CODES.CONFLICT, "流水状态已变化，请刷新后重试", 409);
      }
      // 与退款及确认匹配一致的锁顺序：BT（已锁）→ Contract → Invoice → Payment
      await db.$queryRaw`SELECT id FROM "Contract" WHERE id = ${best.payment.contractId} FOR UPDATE`;
      if (best.payment.invoiceId) {
        await db.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${best.payment.invoiceId} FOR UPDATE`;
      }
      await db.$queryRaw`SELECT id FROM "Payment" WHERE id = ${best.payment.id} FOR UPDATE`;
      const targetPayment = await db.payment.findUnique({ where: { id: best.payment.id } });
      if (!targetPayment || targetPayment.deletedAt !== null || (targetPayment.status !== "PLANNED" && targetPayment.status !== "CONFIRMED")) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "回款状态已变化或已退款，不可自动匹配", 422);
      }
      if (targetPayment.contractId !== best.payment.contractId) {
        throw new ApiError(ERROR_CODES.CONFLICT, "回款归属在匹配期间发生变化，请重试", 409);
      }
      const now = new Date();
      const res = await db.bankTransaction.updateMany({
        where: { id: transactionId, matchStatus: "UNMATCHED", deletedAt: null, direction: "IN" },
        data: {
          matchStatus: "AUTO_MATCHED",
          paymentId: best.payment.id,
          matchScore: best.score,
          matchReason: best.reasons.join("; "),
          matchedAt: now,
          matchedById: user.id,
          paymentPrevStatus: null,
          paymentPrevBankRefNo: null,
          paymentPrevReceivedAt: null,
          paymentPrevReconcileUserId: null,
          paymentPrevReconciledAt: null,
        },
      });
      if (res.count === 0) {
        throw new ApiError(ERROR_CODES.CONFLICT, "流水状态已变化，请刷新后重试", 409);
      }
      const fresh = await db.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      await audit(db, {
        actorId: user.id,
        action: "RECONCILIATION_AUTO_MATCH",
        entity: "BankTransaction",
        entityId: transactionId,
        before: { matchStatus: "UNMATCHED" },
        after: { matchStatus: "AUTO_MATCHED", paymentId: best.payment.id, matchScore: best.score },
      });
      const admins = await listAdminUserIds(db);
      await emit(db, {
        type: "RECONCILIATION_AUTO_MATCHED",
        payload: {
          transactionId: tx.id,
          bankRefNo: tx.bankRefNo,
          amount: Number(tx.amount),
          paymentNo: best.payment.paymentNo,
          customerName: best.payment.customer?.name ?? "",
          score: best.score,
        },
        entityKey: `RECONCILIATION_AUTO_MATCHED:${tx.id}:${now.toISOString()}`,
        receivers: Array.from(new Set([user.id, ...admins])),
      });
      return fresh;
    });

    return {
      action: "AUTO_MATCHED",
      transaction: updated,
      candidates: scored.slice(0, 5),
    };
  }

  // 中置信度: ≥60 分 → 建议匹配
  if (best.score >= 60) {
    const updated = await withReconciliationTransaction(async (db) => {
      const now = new Date();
      const res = await db.bankTransaction.updateMany({
        where: { id: transactionId, matchStatus: "UNMATCHED", deletedAt: null, direction: "IN" },
        data: {
          matchScore: best.score,
          matchReason: `建议匹配: ${best.reasons.join("; ")}`,
        },
      });
      if (res.count === 0) {
        throw new ApiError(ERROR_CODES.CONFLICT, "流水状态已变化，请刷新后重试", 409);
      }
      const fresh = await db.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      await audit(db, {
        actorId: user.id,
        action: "RECONCILIATION_SUGGEST",
        entity: "BankTransaction",
        entityId: transactionId,
        before: { matchStatus: "UNMATCHED" },
        after: { matchStatus: "UNMATCHED", matchScore: best.score },
      });
      const admins = await listAdminUserIds(db);
      await emit(db, {
        type: "RECONCILIATION_SUGGESTION",
        payload: {
          transactionId: tx.id,
          bankRefNo: tx.bankRefNo,
          amount: Number(tx.amount),
          customerName: best.payment.customer?.name ?? "",
          candidateCount: scored.length,
        },
        entityKey: `RECONCILIATION_SUGGESTION:${tx.id}:${now.toISOString()}`,
        receivers: Array.from(new Set([user.id, ...admins])),
      });
      return fresh;
    });

    return {
      action: "SUGGESTED",
      transaction: updated,
      candidates: scored.slice(0, 5),
    };
  }

  return { action: "NO_MATCH", transaction: tx, candidates: scored.slice(0, 5) };
}

/**
 * 批量自动匹配
 */
const BATCH_MATCH_LIMIT = 200;
export async function autoMatchBatch(
  user: SessionUser,
  transactionIds?: string[]
): Promise<{ matched: number; suggested: number; unmatched: number; failed: number; scanned: number; batchLimit: number }> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);

  const where: Prisma.BankTransactionWhereInput = {
    deletedAt: null,
    matchStatus: "UNMATCHED",
    direction: "IN",
    ...(transactionIds ? { id: { in: transactionIds } } : {}),
  };

  const pool = await prisma.bankTransaction.findMany({ where, take: BATCH_MATCH_LIMIT, orderBy: [{ createdAt: "asc" }] });
  let matched = 0;
  let suggested = 0;
  let unmatchedCount = 0;
  let failedCount = 0;

  for (const tx of pool) {
    try {
      const result = await autoMatchTransaction(user, tx.id);
      if (result.action === "AUTO_MATCHED") matched++;
      else if (result.action === "SUGGESTED") suggested++;
      else unmatchedCount++;
    } catch (e) {
      failedCount++;
      console.warn("[reconciliation] autoMatchBatch item failed", {
        transactionId: tx.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return {
    matched,
    suggested,
    unmatched: unmatchedCount,
    failed: failedCount,
    scanned: pool.length,
    batchLimit: BATCH_MATCH_LIMIT,
  };
}

// =====================================================
// 匹配操作
// =====================================================

/** 处于"已关联"区间的匹配状态 — 这些状态会占用 paymentId */
const MATCHED_STATUSES = ["AUTO_MATCHED", "CONFIRMED_MATCHED", "MANUAL_MATCHED"] as const;

/**
 * 校验回款未被其它流水占用（一对一占用约束）。
 * 不加这个校验时，同一笔回款可以被多条流水重复确认，金额统计会翻倍。
 */
async function assertPaymentNotOccupied(
  db: Prisma.TransactionClient,
  transactionId: string,
  paymentId: string
): Promise<void> {
  const occupied = await db.bankTransaction.findFirst({
    where: {
      paymentId,
      deletedAt: null,
      matchStatus: { in: [...MATCHED_STATUSES] },
      id: { not: transactionId },
    },
    select: { id: true, bankRefNo: true },
  });
  if (occupied) {
    throw new ApiError(
      ERROR_CODES.VALIDATION_FAILED,
      `该回款已关联银行流水 ${occupied.bankRefNo}，请先取消原匹配`,
      422
    );
  }
}

/**
 * 匹配写回共享逻辑（调用方已持有锁顺序：流水行 → 合同行 → 发票行 → 回款行的 FOR UPDATE 行锁并锁后重读）。
 *   - R-10/R-11/R-12 守门（带 deletedAt: null 过滤）；
 *   - 金额一致（容差 0.01）推进到 RECONCILED 记对账人/对账时间；
 *   - 金额不一致（>0.01）创建 AMOUNT_MISMATCH（difference 存带正负号的 流水-回款，绝对值 >100 HIGH）：
 *     PLANNED 回款推进到 CONFIRMED（入账但差异未清）而非 RECONCILED，已 CONFIRMED 保持 CONFIRMED；
 *   - paymentPrev* 快照仅在首次写回（paymentPrevStatus 为空）时写入，绝不二次覆盖原快照；
 *   - PAYMENT_RECEIVED 仅新入账（PLANNED 进入实收池）发送，entityKey 与回款 confirm 一致；差异通知按差异 ID 唯一。
 */
async function writebackPaymentOnMatch(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  transaction: BankTransaction,
  payment: Payment,
  matchedStatus: "CONFIRMED_MATCHED" | "MANUAL_MATCHED",
  auditAction: "RECONCILIATION_CONFIRM_MATCH" | "RECONCILIATION_MANUAL_MATCH"
): Promise<BankTransaction> {
  await assertPaymentNotOccupied(tx, transaction.id, payment.id);

  if (payment.status !== "PLANNED" && payment.status !== "CONFIRMED") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `回款当前状态 ${payment.status}，不可匹配`, 422);
  }

  const txAmount = new Prisma.Decimal(transaction.amount.toString());
  const payAmount = new Prisma.Decimal(payment.amount.toString());
  const signedDiff = txAmount.minus(payAmount);
  const absDiff = signedDiff.abs();
  const isMismatch = absDiff.greaterThan(MONEY_TOLERANCE);

  let discrepancy: { id: string; severity: string; description: string } | null = null;
  let createdNewDiscrepancy = false;
  if (isMismatch) {
    const existingOpen = await tx.reconciliationDiscrepancy.findFirst({
      where: { bankTransactionId: transaction.id, type: "AMOUNT_MISMATCH", status: "OPEN" },
    });
    if (existingOpen) {
      discrepancy = existingOpen;
    } else {
      const signLabel = signedDiff.greaterThan(0) ? "+" : "";
      discrepancy = await tx.reconciliationDiscrepancy.create({
        data: {
          type: "AMOUNT_MISMATCH",
          severity: absDiff.greaterThan(100) ? "HIGH" : "MEDIUM",
          bankTransactionId: transaction.id,
          paymentId: payment.id,
          invoiceId: payment.invoiceId,
          expectedAmount: payment.amount,
          actualAmount: transaction.amount,
          difference: signedDiff,
          description: `银行流水金额 ¥${txAmount.toFixed(2)} 与回款金额 ¥${payAmount.toFixed(2)} 不一致，差额（流水-回款）¥${signLabel}${signedDiff.toFixed(2)}`,
        },
      });
      createdNewDiscrepancy = true;
    }
  }

  const wasPlanned = payment.status === "PLANNED";
  const ref = transaction.bankRefNo;

  // R-10: 流水号唯一 (在 CONFIRMED/RECONCILED 池里, 已删除记录不占号)
  const dup = await tx.payment.findFirst({
    where: { bankRefNo: ref, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null, NOT: { id: payment.id } },
  });
  if (dup) throw new ApiError(ERROR_CODES.PAYMENT_DUPLICATE_REF, `流水号 ${ref} 已存在`, 409);

  let matchedAllocInvoiceIds: string[] = [];
  if (wasPlanned) {
    // R-11/R-12 仅在新入账 (PLANNED → 入池) 时校验; 已 CONFIRMED 的回款在原 confirm 时已校验过
    const TOL = MONEY_TOLERANCE;
    const allocRows = await tx.paymentAllocation.findMany({
      where: { paymentId: payment.id },
      select: { invoiceId: true, amount: true },
    });
    matchedAllocInvoiceIds = allocRows.map((a) => a.invoiceId);
    await assertInvoicePaidLimitInTx(tx, {
      excludePaymentId: payment.id,
      proposed: { invoiceId: payment.invoiceId, amount: payment.amount, allocations: allocRows },
      invoiceIdsToCheck: collectSortedInvoiceIds([payment.invoiceId], matchedAllocInvoiceIds),
    });
    const sumC = await tx.payment.aggregate({
      where: { contractId: payment.contractId, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null, NOT: { id: payment.id } },
      _sum: { amount: true },
    });
    const contract = await tx.contract.findUniqueOrThrow({ where: { id: payment.contractId } });
    const sumCAmt = new Prisma.Decimal(sumC._sum.amount?.toString() ?? "0");
    const contractAmt = new Prisma.Decimal(contract.totalAmount.toString());
    if (sumCAmt.plus(payment.amount.toString()).greaterThan(contractAmt.plus(TOL))) {
      throw new ApiError(ERROR_CODES.PAYMENT_OVER_CONTRACT, "该合同累计回款将超过合同总额", 422);
    }
  }

  const now = new Date();
  const targetPaymentStatus = !isMismatch ? "RECONCILED" : wasPlanned ? "CONFIRMED" : "CONFIRMED";
  const wasNewlyReceived = wasPlanned;

  const updated = await tx.bankTransaction.update({
    where: { id: transaction.id },
    data: {
      matchStatus: matchedStatus,
      paymentId: payment.id,
      // 完整快照以 paymentPrevStatus + paymentPrevReceivedAt 同时非空判定（receivedAt 非空是新建完整快照标志）；
      // 半快照（历史行仅有 prevStatus）在 AUTO_MATCHED 首次确认时补齐为当前回款完整快照，完整快照绝不覆盖
      ...(!hasCompletePaymentSnapshot(transaction)
        ? {
            paymentPrevStatus: payment.status,
            paymentPrevBankRefNo: payment.bankRefNo,
            paymentPrevReceivedAt: payment.receivedAt,
            paymentPrevReconcileUserId: payment.reconcileUserId,
            paymentPrevReconciledAt: payment.reconciledAt,
          }
        : {}),
      matchedAt: now,
      matchedById: user.id,
    },
  });

  await tx.payment.update({
    where: { id: payment.id },
    data: isMismatch
      ? wasPlanned
        ? {
            bankRefNo: ref,
            status: "CONFIRMED",
            receivedAt: transaction.transactionDate,
            reconcileUserId: null,
            reconciledAt: null,
            confirmedAt: payment.confirmedAt ?? now,
          }
        : { bankRefNo: ref }
      : {
          bankRefNo: ref,
          status: "RECONCILED",
          reconcileUserId: user.id,
          reconciledAt: now,
          confirmedAt: payment.confirmedAt ?? now,
          ...(wasPlanned ? { receivedAt: transaction.transactionDate } : {}),
        },
  });
  if (wasPlanned) {
    await syncPaymentPlansForInvoiceIdsInTx(
      tx,
      collectSortedInvoiceIds([payment.invoiceId], matchedAllocInvoiceIds),
      user.id,
    );
  }

  await audit(tx, {
    actorId: user.id,
    action: auditAction,
    entity: "BankTransaction",
    entityId: transaction.id,
    before: { matchStatus: transaction.matchStatus, paymentStatus: payment.status },
    after: {
      matchStatus: matchedStatus,
      paymentId: payment.id,
      paymentStatus: targetPaymentStatus,
      difference: signedDiff.toFixed(2),
      mismatch: isMismatch,
    },
  });

  if (wasNewlyReceived || createdNewDiscrepancy) {
    const admins = await listAdminUserIds(tx);
    if (wasNewlyReceived) {
      const ct = await tx.contract.findUniqueOrThrow({ where: { id: payment.contractId }, select: { ownerUserId: true } });
      const customer = await tx.customer.findUniqueOrThrow({ where: { id: payment.customerId }, select: { name: true } });
      await emit(tx, {
        type: "PAYMENT_RECEIVED",
        payload: { paymentId: payment.id, paymentNo: payment.paymentNo, amount: Number(payment.amount), customerName: customer.name },
        entityKey: `PAYMENT_RECEIVED:${payment.id}`,
        receivers: Array.from(new Set([ct.ownerUserId, payment.recorderUserId, ...admins])),
      });
    }
    if (createdNewDiscrepancy && discrepancy) {
      await emit(tx, {
        type: "RECONCILIATION_DISCREPANCY",
        payload: {
          discrepancyId: discrepancy.id,
          bankTransactionId: transaction.id,
          type: "AMOUNT_MISMATCH",
          severity: discrepancy.severity,
          description: discrepancy.description,
        },
        entityKey: `RECONCILIATION_DISCREPANCY:${discrepancy.id}`,
        receivers: Array.from(new Set([user.id, ...admins])),
      });
    }
  }

  return updated;
}

class MatchLockSetChangedError extends Error {
  readonly code = "P2034";
}
/** 锁顺序：BankTransaction → advisory(ref) → Contract → Invoice(sorted) → Payment；锁后重读校验，防并发重复占用与 TOCTOU。 */
async function executeMatchInTx(
  tx: Prisma.TransactionClient,
  user: SessionUser,
  transactionId: string,
  paymentId: string,
  matchedStatus: "CONFIRMED_MATCHED" | "MANUAL_MATCHED",
  auditAction: "RECONCILIATION_CONFIRM_MATCH" | "RECONCILIATION_MANUAL_MATCH"
): Promise<BankTransaction> {
  const lockedBt = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "BankTransaction" WHERE id = ${transactionId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (lockedBt.length === 0) throw new ApiError(ERROR_CODES.NOT_FOUND, "银行流水不存在", 404);
  const transaction = await tx.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });

  if (transaction.matchStatus === "CONFIRMED_MATCHED" || transaction.matchStatus === "MANUAL_MATCHED") {
    if (transaction.paymentId === paymentId) {
      // 同流水同回款幂等返回，不重复推进、不重复发通知或建差异
      return transaction;
    }
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "已确认匹配的流水请先取消匹配再改绑", 422);
  }
  if (transaction.matchStatus === "IGNORED") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "已忽略流水请先取消忽略再匹配", 422);
  }
  if (transaction.matchStatus !== "UNMATCHED" && transaction.matchStatus !== "AUTO_MATCHED") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `流水当前状态 ${transaction.matchStatus} 不可匹配`, 422);
  }
  if (transaction.matchStatus === "AUTO_MATCHED" && transaction.paymentId !== paymentId) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "该流水已自动匹配到其他回款，请先取消原匹配", 422);
  }

  const ref = transaction.bankRefNo;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ref})::bigint)`;

  // 仅用预读确定要锁的合同/发票 id，锁完 Payment 后再重读真实字段与状态
  const prePay = await tx.payment.findFirst({
    where: { id: paymentId, deletedAt: null },
    select: { id: true, contractId: true, invoiceId: true },
  });
  if (!prePay) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款记录不存在", 404);
  await tx.$queryRaw`SELECT id FROM "Contract" WHERE id = ${prePay.contractId} AND "deletedAt" IS NULL FOR UPDATE`;
  const preAllocIds = (await tx.paymentAllocation.findMany({
    where: { paymentId },
    select: { invoiceId: true },
  })).map((r) => r.invoiceId);
  const lockedInvoiceIds = collectSortedInvoiceIds([prePay.invoiceId], preAllocIds);
  await lockInvoicesSortedForUpdate(tx, lockedInvoiceIds);
  const lockedPay = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Payment" WHERE id = ${paymentId} AND "deletedAt" IS NULL FOR UPDATE`;
  if (lockedPay.length === 0) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款记录不存在", 404);
  const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
  if (payment.deletedAt) throw new ApiError(ERROR_CODES.NOT_FOUND, "回款记录不存在", 404);
  if (payment.contractId !== prePay.contractId || payment.invoiceId !== prePay.invoiceId) {
    throw new ApiError(ERROR_CODES.CONFLICT, "回款关联信息在匹配期间发生变化，请重试", 409);
  }
  const postAllocIds = (await tx.paymentAllocation.findMany({
    where: { paymentId },
    select: { invoiceId: true },
  })).map((r) => r.invoiceId);
  if (postAllocIds.some((id) => !lockedInvoiceIds.includes(id))) {
    throw new MatchLockSetChangedError("分摊发票集在匹配加锁期间发生变化");
  }

  return writebackPaymentOnMatch(tx, user, transaction, payment, matchedStatus, auditAction);
}

/**
 * 确认匹配（财务复核后确认）
 */
export async function confirmMatch(
  user: SessionUser,
  transactionId: string,
  paymentId: string
): Promise<BankTransaction> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);
  return withReconciliationTransaction((tx) =>
    executeMatchInTx(tx, user, transactionId, paymentId, "CONFIRMED_MATCHED", "RECONCILIATION_CONFIRM_MATCH"),
  );
}

/**
 * 手动匹配
 */
export async function manualMatch(
  user: SessionUser,
  transactionId: string,
  paymentId: string
): Promise<BankTransaction> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);
  return withReconciliationTransaction((tx) =>
    executeMatchInTx(tx, user, transactionId, paymentId, "MANUAL_MATCHED", "RECONCILIATION_MANUAL_MATCH"),
  );
}

/** 完整快照判定：receivedAt 在 Payment 上恒非空，故 prevReceivedAt 非空可可靠区分“完整新快照”与“旧迁移半快照”。 */
function hasCompletePaymentSnapshot(bt: BankTransaction): boolean {
  return bt.paymentPrevStatus !== null && bt.paymentPrevReceivedAt !== null;
}

function resetBankToUnmatchedFields() {
  return {
    matchStatus: "UNMATCHED",
    paymentId: null,
    paymentPrevStatus: null,
    paymentPrevBankRefNo: null,
    paymentPrevReceivedAt: null,
    paymentPrevReconcileUserId: null,
    paymentPrevReconciledAt: null,
    matchScore: null,
    matchReason: null,
    matchedAt: null,
    matchedById: null,
  } satisfies Prisma.BankTransactionUncheckedUpdateInput;
}

/**
 * 取消匹配：
 *   - 仅 UNMATCHED 拒绝 422；IGNORED 仅重置流水表不动 Payment；
 *   - 有 paymentPrevStatus 快照且回款仍处匹配后状态（CONFIRMED/RECONCILED）按快照精确恢复全部字段并同步计划；
 *   - 无快照（如 AUTO_MATCHED 从未改过 Payment）只重置流水表，绝不碰 Payment；
 *   - 关联 OPEN 差异随取消匹配自动关闭。
 */
export async function unmatchTransaction(
  user: SessionUser,
  transactionId: string
): Promise<BankTransaction> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);

  return withReconciliationTransaction(async (tx) => {
    const lockedBt = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "BankTransaction" WHERE id = ${transactionId} AND "deletedAt" IS NULL FOR UPDATE`;
    if (lockedBt.length === 0) throw new ApiError(ERROR_CODES.NOT_FOUND, "银行流水不存在", 404);
    const transaction = await tx.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });

    if (transaction.matchStatus === "UNMATCHED") {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "该流水当前未匹配", 422);
    }
    if (!["AUTO_MATCHED", "CONFIRMED_MATCHED", "MANUAL_MATCHED", "IGNORED"].includes(transaction.matchStatus)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "当前流水状态不支持取消匹配", 422);
    }

    if (transaction.matchStatus === "IGNORED") {
      const updated = await tx.bankTransaction.update({ where: { id: transactionId }, data: resetBankToUnmatchedFields() });
      await audit(tx, {
        actorId: user.id,
        action: "RECONCILIATION_UNMATCH",
        entity: "BankTransaction",
        entityId: transactionId,
        before: { matchStatus: "IGNORED" },
        after: { matchStatus: "UNMATCHED", paymentTouched: false },
      });
      return updated;
    }

    let paymentTouched = false;
    let skippedReason: string | null = null;
    if (transaction.paymentId && hasCompletePaymentSnapshot(transaction)) {
      // 目标恢复原流水号时先按既定顺序在 Contract 锁之前获取 advisory(prevRef)（与 confirm 的 advisory 顺序一致）
      const prevRef = transaction.paymentPrevBankRefNo;
      if (prevRef) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${prevRef})::bigint)`;
      }
      const prePay = await tx.payment.findUnique({ where: { id: transaction.paymentId }, select: { id: true, contractId: true, invoiceId: true } });
      if (prePay) {
        await tx.$queryRaw`SELECT id FROM "Contract" WHERE id = ${prePay.contractId} FOR UPDATE`;
        const preAllocIds = (await tx.paymentAllocation.findMany({
          where: { paymentId: prePay.id },
          select: { invoiceId: true },
        })).map((r) => r.invoiceId);
        await lockInvoicesSortedForUpdate(tx, collectSortedInvoiceIds([prePay.invoiceId], preAllocIds));
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${prePay.id} FOR UPDATE`;
        const payment = await tx.payment.findUnique({ where: { id: prePay.id } });
        if (payment && payment.deletedAt === null && (payment.status === "CONFIRMED" || payment.status === "RECONCILED")) {
          const prevStatus = transaction.paymentPrevStatus!;
          // R-10 保护：恢复回 CONFIRMED/RECONCILED 且原 bankRefNo 非空时，不得与另一笔已确认/已对账回款重复占号
          if ((prevStatus === "CONFIRMED" || prevStatus === "RECONCILED") && prevRef) {
            const dup = await tx.payment.findFirst({
              where: { bankRefNo: prevRef, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null, NOT: { id: payment.id } },
              select: { id: true },
            });
            if (dup) {
              // 抛错触发整个事务回滚：保留原匹配与回款当前状态，不写半截恢复
              throw new ApiError(ERROR_CODES.PAYMENT_DUPLICATE_REF, `原银行流水号 ${prevRef} 已被其他已确认回款占用，请先处理占用后再取消匹配`, 409);
            }
          }
          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: prevStatus,
              bankRefNo: transaction.paymentPrevBankRefNo,
              receivedAt: transaction.paymentPrevReceivedAt ?? payment.receivedAt,
              reconcileUserId: transaction.paymentPrevReconcileUserId,
              reconciledAt: transaction.paymentPrevReconciledAt,
              confirmedAt: (prevStatus === "CONFIRMED" || prevStatus === "RECONCILED")
                ? (payment.confirmedAt ?? new Date())
                : null,
            },
          });
          paymentTouched = true;
          if (prevStatus !== "CONFIRMED" && prevStatus !== "RECONCILED") {
            await clearPaymentAllocationsAndSyncPlansInTx(tx, payment.id, payment.invoiceId, user.id);
          }
        } else {
          skippedReason = "PAYMENT_STATUS_CHANGED";
        }
      } else {
        skippedReason = "PAYMENT_MISSING";
      }
    } else {
      skippedReason = transaction.paymentPrevStatus !== null ? "INCOMPLETE_PAYMENT_SNAPSHOT" : "NO_PAYMENT_SNAPSHOT";
    }

    await tx.reconciliationDiscrepancy.updateMany({
      where: { bankTransactionId: transaction.id, status: "OPEN" },
      data: {
        status: "RESOLVED",
        resolution: "取消银行流水匹配，差异随关联撤销自动关闭",
        resolvedAt: new Date(),
        resolvedById: user.id,
      },
    });

    const updated = await tx.bankTransaction.update({ where: { id: transactionId }, data: resetBankToUnmatchedFields() });
    await audit(tx, {
      actorId: user.id,
      action: "RECONCILIATION_UNMATCH",
      entity: "BankTransaction",
      entityId: transactionId,
      before: { matchStatus: transaction.matchStatus, paymentId: transaction.paymentId, paymentPrevStatus: transaction.paymentPrevStatus },
      after: { matchStatus: "UNMATCHED", paymentTouched, ...(skippedReason ? { skippedReason } : {}) },
    });
    return updated;
  });
}

/**
 * 忽略流水（仅允许 UNMATCHED，已 IGNORED 幂等；已匹配须先取消匹配）
 */
export async function ignoreTransaction(
  user: SessionUser,
  transactionId: string
): Promise<BankTransaction> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);

  return withReconciliationTransaction(async (tx) => {
    const lockedBt = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "BankTransaction" WHERE id = ${transactionId} AND "deletedAt" IS NULL FOR UPDATE`;
    if (lockedBt.length === 0) throw new ApiError(ERROR_CODES.NOT_FOUND, "银行流水不存在", 404);
    const transaction = await tx.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
    if (transaction.matchStatus === "IGNORED") return transaction;
    if (transaction.matchStatus !== "UNMATCHED") {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅未匹配流水可忽略；已匹配流水请先取消匹配", 422);
    }
    const updated = await tx.bankTransaction.update({
      where: { id: transactionId },
      data: { matchStatus: "IGNORED", paymentId: null, matchScore: null, matchReason: null, matchedAt: null, matchedById: null },
    });
    await audit(tx, {
      actorId: user.id,
      action: "RECONCILIATION_IGNORE",
      entity: "BankTransaction",
      entityId: transactionId,
      before: { matchStatus: "UNMATCHED" },
      after: { matchStatus: "IGNORED" },
    });
    return updated;
  });
}

/** 取消忽略（仅 IGNORED → UNMATCHED，不动 Payment） */
export async function unignoreTransaction(
  user: SessionUser,
  transactionId: string
): Promise<BankTransaction> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);

  return withReconciliationTransaction(async (tx) => {
    const lockedBt = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "BankTransaction" WHERE id = ${transactionId} AND "deletedAt" IS NULL FOR UPDATE`;
    if (lockedBt.length === 0) throw new ApiError(ERROR_CODES.NOT_FOUND, "银行流水不存在", 404);
    const transaction = await tx.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
    if (transaction.matchStatus !== "IGNORED") {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅已忽略流水可取消忽略", 422);
    }
    const updated = await tx.bankTransaction.update({
      where: { id: transactionId },
      data: { matchStatus: "UNMATCHED", paymentId: null, matchScore: null, matchReason: null, matchedAt: null, matchedById: null },
    });
    await audit(tx, {
      actorId: user.id,
      action: "RECONCILIATION_UNIGNORE",
      entity: "BankTransaction",
      entityId: transactionId,
      before: { matchStatus: "IGNORED" },
      after: { matchStatus: "UNMATCHED" },
    });
    return updated;
  });
}

// =====================================================
// 查询服务
// =====================================================

export async function listBankTransactions(
  user: SessionUser,
  params: {
    page: number;
    pageSize: number;
    matchStatus?: string;
    keyword?: string;
    startDate?: string;
    endDate?: string;
    minAmount?: number;
    maxAmount?: number;
    direction?: string;
  }
) {
  requireReconciliationPermission(user, ACTION.READ);

  const { page, pageSize, matchStatus, keyword, startDate, endDate, minAmount, maxAmount, direction } = params;

  // 用 AND 数组组合各条件，避免非建议 OR 覆盖关键词 OR；UNMATCHED 仅指非建议待匹配（与汇总卡一致）
  const andClauses: Prisma.BankTransactionWhereInput[] = [{ deletedAt: null }];
  if (direction) andClauses.push({ direction });
  if (matchStatus === "SUGGESTED") {
    andClauses.push({ matchStatus: "UNMATCHED", matchScore: { gte: 60 } });
  } else if (matchStatus === "UNMATCHED") {
    andClauses.push({ matchStatus: "UNMATCHED", OR: [{ matchScore: null }, { matchScore: { lt: 60 } }] });
  } else if (matchStatus) {
    andClauses.push({ matchStatus });
  }
  if (keyword) {
    andClauses.push({
      OR: [
        { bankRefNo: { contains: keyword, mode: "insensitive" } },
        { counterpartyName: { contains: keyword, mode: "insensitive" } },
        { summary: { contains: keyword, mode: "insensitive" } },
      ],
    });
  }
  if (startDate || endDate) {
    andClauses.push({
      transactionDate: {
        ...(startDate ? { gte: parseFlexibleBoundary(startDate, false) } : {}),
        ...(endDate ? { lte: parseFlexibleBoundary(endDate, true) } : {}),
      },
    });
  }
  if (minAmount !== undefined || maxAmount !== undefined) {
    andClauses.push({
      amount: {
        ...(minAmount !== undefined ? { gte: new Prisma.Decimal(minAmount) } : {}),
        ...(maxAmount !== undefined ? { lte: new Prisma.Decimal(maxAmount) } : {}),
      },
    });
  }
  const where: Prisma.BankTransactionWhereInput = { AND: andClauses };

  const [list, total] = await Promise.all([
    prisma.bankTransaction.findMany({
      where,
      orderBy: [{ transactionDate: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        payment: {
          select: {
            id: true,
            paymentNo: true,
            amount: true,
            status: true,
            invoice: { select: { invoiceNo: true, applicationNo: true } },
            contract: { select: { contractNo: true } },
            customer: { select: { name: true } },
          },
        },
      },
    }),
    prisma.bankTransaction.count({ where }),
  ]);

  return { list, total, page, pageSize };
}

export async function getBankTransaction(user: SessionUser, id: string) {
  requireReconciliationPermission(user, ACTION.READ);

  const tx = await prisma.bankTransaction.findFirst({
    where: { id, deletedAt: null },
    include: {
      payment: {
        include: {
          invoice: true,
          contract: true,
          customer: true,
        },
      },
    },
  });
  if (!tx) throw new ApiError(ERROR_CODES.NOT_FOUND, "银行流水不存在", 404);

  // 如果未匹配，实时计算候选
  let candidates: MatchCandidate[] = [];
  if (tx.matchStatus === "UNMATCHED") {
    const rawCandidates = await findCandidatePayments(tx);
    candidates = rawCandidates
      .map((p) => {
        const { score, reasons } = scoreCandidate(tx, p);
        return { payment: p, score, reasons };
      })
      .filter((c) => c.score >= 40)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
  }

  return { ...tx, candidates };
}

export async function getReconciliationSummary(user: SessionUser): Promise<ReconciliationSummary> {
  requireReconciliationPermission(user, ACTION.READ);

  const [unmatched, suggested, autoMatched, confirmed, ignored, discrepancy] = await Promise.all([
    prisma.bankTransaction.count({ where: { deletedAt: null, matchStatus: "UNMATCHED", OR: [{ matchScore: null }, { matchScore: { lt: 60 } }] } }),
    prisma.bankTransaction.count({ where: { deletedAt: null, matchStatus: "UNMATCHED", matchScore: { gte: 60 } } }),
    prisma.bankTransaction.count({ where: { deletedAt: null, matchStatus: "AUTO_MATCHED" } }),
    prisma.bankTransaction.count({ where: { deletedAt: null, matchStatus: { in: ["CONFIRMED_MATCHED", "MANUAL_MATCHED"] } } }),
    prisma.bankTransaction.count({ where: { deletedAt: null, matchStatus: "IGNORED" } }),
    prisma.reconciliationDiscrepancy.count({ where: { status: "OPEN" } }),
  ]);

  return {
    unmatchedCount: unmatched,
    suggestedCount: suggested,
    autoMatchedCount: autoMatched,
    confirmedCount: confirmed,
    ignoredCount: ignored,
    discrepancyCount: discrepancy,
  };
}

export async function listDiscrepancies(
  user: SessionUser,
  params: { page: number; pageSize: number; status?: string; severity?: string }
) {
  requireReconciliationPermission(user, ACTION.READ);

  const { page, pageSize, status, severity } = params;
  const where: Prisma.ReconciliationDiscrepancyWhereInput = {
    ...(status ? { status } : {}),
    ...(severity ? { severity } : {}),
  };

  const [list, total] = await Promise.all([
    prisma.reconciliationDiscrepancy.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.reconciliationDiscrepancy.count({ where }),
  ]);

  return { list, total, page, pageSize };
}

export async function resolveDiscrepancy(
  user: SessionUser,
  id: string,
  resolution: string
): Promise<{ id: string; status: string }> {
  requireReconciliationPermission(user, ACTION.UPDATE);
  requireFinanceOrAdmin(user);

  return prisma.$transaction(async (tx) => {
    const cleanResolution = resolution.trim();
    const res = await tx.reconciliationDiscrepancy.updateMany({
      where: { id, status: "OPEN" },
      data: {
        status: "RESOLVED",
        resolution: cleanResolution,
        resolvedAt: new Date(),
        resolvedById: user.id,
      },
    });
    if (res.count === 0) {
      const existing = await tx.reconciliationDiscrepancy.findUnique({ where: { id }, select: { id: true } });
      if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "差异记录不存在", 404);
      throw new ApiError(ERROR_CODES.CONFLICT, "差异已处理，请勿重复操作", 409);
    }
    await audit(tx, {
      actorId: user.id,
      action: "RECONCILIATION_DISCREPANCY_RESOLVE",
      entity: "ReconciliationDiscrepancy",
      entityId: id,
      before: { status: "OPEN" },
      after: { status: "RESOLVED", resolution: cleanResolution },
    });
    return tx.reconciliationDiscrepancy.findUniqueOrThrow({ where: { id }, select: { id: true, status: true } });
  });
}
