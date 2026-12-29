import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { parseIsoDateOnly } from "@/lib/shared/business-date";

export type OcrPage = { page: number; text: string };
export type EvidenceRef = { page: number; quote: string };

export const ocrPagesSchema = z.array(z.object({ page: z.number().int().min(1), text: z.string() }).strict());

export const evidenceRefSchema = z.object({
  page: z.number().int().min(1).max(1000),
  quote: z.string().min(8).max(240)
}).strict();

export function evFieldSchema<T extends z.ZodType>(valueSchema: T) {
  return z.object({ value: valueSchema, evidence: evidenceRefSchema.nullable() }).strict();
}

export function parseOcrPages(value: unknown): OcrPage[] {
  const parsed = ocrPagesSchema.parse(value);
  return [...parsed].sort((a, b) => a.page - b.page);
}

export function cleanOcrPageText(raw: string): string {
  return raw
    .replace(/<｜box｜>[\s\S]*?<｜\/box｜>/g, "")
    .replace(/<｜\/?ref｜>/g, "")
    .replace(/<｜[^｜>]{1,40}｜>/g, "")
    .replace(/\$(\d[\d,.\s\\%]*)\$/g, "$1")
    .replace(/\\\(/g, "")
    .replace(/\\\)/g, "")
    .replace(/\\\[/g, "")
    .replace(/\\\]/g, "")
    .replace(/\\%/g, "%")
    .replace(/\\,/g, ",")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeEvidence(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, "");
}

export function normalizeEvidenceText(value: string): string {
  return normalizeEvidence(value);
}

/** 证据 quote 必须是该页清洗文本的连续子串; 成功返回 trim 后的原始 quote。 */
export function verifyEvidence(pages: OcrPage[], ref: EvidenceRef | null | undefined): EvidenceRef | null {
  if (!ref) return null;
  const quote = ref.quote.trim();
  if (quote.length < 8 || quote.length > 240) return null;
  const page = pages.find((p) => p.page === ref.page);
  if (!page) return null;
  const nq = normalizeEvidence(quote);
  if (nq.length < 6 || nq.length > 240) return null;
  if (!normalizeEvidence(page.text).includes(nq)) return null;
  return { page: ref.page, quote };
}

/** 金额值必须在证据 quote 中有对应数字 + 单位/币符/小数, 并用 Decimal 等值比较。 */
export function quoteSupportsAmount(quote: string, value: string): boolean {
  const cleanQuote = quote.replace(/\\%/g, "%").replace(/\\,/g, ",").replace(/\\\(/g, "").replace(/\\\)/g, "").replace(/\\/g, "");
  let target: Prisma.Decimal;
  try {
    target = new Prisma.Decimal(value);
  } catch {
    return false;
  }
  if (!target.greaterThan(0)) return false;
  const re = /(¥|￥|RMB|CNY)?\s*(\d[\d,]*(?:\.\d+)?)\s*(亿|万|千|元)?/gi;
  for (const m of cleanQuote.matchAll(re)) {
    const marker = m[1] ?? "";
    const rawNum = (m[2] ?? "").replace(/,/g, "");
    const unit = m[3] ?? "";
    if (!marker && !unit && !rawNum.includes(".")) continue;
    let amount = new Prisma.Decimal(rawNum);
    if (unit === "亿") amount = amount.mul(100_000_000);
    else if (unit === "万") amount = amount.mul(10_000);
    else if (unit === "千") amount = amount.mul(1_000);
    if (amount.equals(target)) return true;
  }
  return false;
}

export function quoteSupportsDate(quote: string, isoDate: string): boolean {
  const target = parseIsoDateOnly(isoDate);
  if (!target) return false;
  const re = /(\d{4})\s*[年\/\-.]\s*(\d{1,2})\s*[月\/\-.]\s*(\d{1,2})\s*日?/g;
  for (const m of quote.matchAll(re)) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y === target.year && mo === target.month && d === target.day && parseIsoDateOnly(`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`)) {
      return true;
    }
  }
  return false;
}

export function quoteSupportsPercent(quote: string, percentValue: string): boolean {
  if (!/^\d+(?:\.\d+)?$/.test(percentValue)) return false;
  const target = new Prisma.Decimal(percentValue);
  const cleanQuote = quote.replace(/\\%/g, "%").replace(/\\/g, "");
  for (const m of cleanQuote.matchAll(/(\d+(?:\.\d+)?)\s*[%％]/g)) {
    if (new Prisma.Decimal(m[1]!).equals(target)) return true;
  }
  return false;
}

export function quoteSupportsCode(quote: string, value: string): boolean {
  const v = value.trim().toUpperCase().replace(/\s+/g, "");
  if (v.length < 4 || v.length > 80) return false;
  return normalizeEvidence(quote).toUpperCase().includes(v);
}

export type FactItem = { label: string; valueText: string; evidence?: EvidenceRef };
export type FactMap = Record<string, FactItem>;

const PLACEHOLDER_RE = /\{\{\s*fact:([A-Z][A-Z0-9_]{1,40})\s*\}\}/g;

/** 模型只允许通过 {{fact:KEY}} 引用数值/日期; 模板其余部分禁止出现数字。 */
export function renderFactTemplate(
  template: string,
  facts: FactMap,
  opts?: { minLength?: number; maxLength?: number }
): { text: string; factKeys: string[] } {
  if (typeof template !== "string" || template.length > 2000) throw new Error("模板长度不合法");
  const withoutTokens = template.replace(PLACEHOLDER_RE, "");
  if (withoutTokens.includes("{{") || withoutTokens.includes("}}")) throw new Error("模板含未闭合或非法占位符");
  if (/[0-9０-９]/.test(withoutTokens)) throw new Error("模板含未经事实占位符引用的数字");
  const factKeys: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const key = match[1]!;
    if (!Object.prototype.hasOwnProperty.call(facts, key)) throw new Error(`模板引用了不存在的事实键: ${key}`);
    factKeys.push(key);
  }
  const text = template.replace(PLACEHOLDER_RE, (_all, key: string) => facts[key]!.valueText).trim();
  const minLength = opts?.minLength ?? 1;
  const maxLength = opts?.maxLength ?? 800;
  if (text.length < minLength || text.length > maxLength) throw new Error(`替换后文本长度须在 ${minLength}~${maxLength} 之间`);
  return { text, factKeys: Array.from(new Set(factKeys)) };
}

export function factCatalogForPrompt(facts: FactMap): Array<{ key: string; label: string; valueText: string }> {
  return Object.entries(facts).map(([key, f]) => ({ key, label: f.label, valueText: f.valueText }));
}

/** 额外从数据库拼接的自由文本出域前去个人联系方式/银行账号/证件/邮箱。合同 OCR 原文不调用此函数。 */
export function scrubFreeText(value: string): string {
  return value
    .replace(/(?<!\d)\d{16,19}(?!\d)/g, "[长账号已隐藏]")
    .replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, "[证件号已隐藏]")
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[手机号已隐藏]")
    .replace(/(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)/g, "[座机已隐藏]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[邮箱已隐藏]")
    .slice(0, 500);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, canonicalize(obj[k])]));
  }
  if (value instanceof Prisma.Decimal) return value.toString();
  return value;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalHash(value: unknown): string {
  return sha256Hex(JSON.stringify(canonicalize(value)));
}
