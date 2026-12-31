// 确定性自然语言条件解析 (纯函数, 不触库)。
// 所有“今天/本周/上月/季度”均以东八区业务日历计算; 金额裸数字为精确值, 不再乘 1.5。
import { businessDateParts, businessDayEnd, businessDayStart } from "@/lib/shared/business-date";

export type SearchCategory = "customer" | "contract" | "invoice" | "payment";

export type ParsedQuery = {
  originalQuery: string;
  keywords: string[];
  timeRange?: { from: Date; to: Date; label: string };
  amountRange?: { min?: number; max?: number; exclusiveMin?: boolean; exclusiveMax?: boolean; label: string };
  status?: string[];
  category?: SearchCategory;
  filters: Record<string, unknown>;
  confidence: number;
  suggestions?: string[];
};

const DAY_MS = 86_400_000;

function dayRange(y: number, m: number, d: number, label: string) {
  return { from: businessDayStart(y, m, d), to: businessDayEnd(y, m, d), label };
}

function monthRange(y: number, m: number, label: string) {
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: businessDayStart(y, m, 1), to: businessDayEnd(y, m, lastDay), label };
}

function quarterRange(y: number, quarterIndex0: number, label: string) {
  const firstMonth = quarterIndex0 * 3 + 1;
  const lastMonth = firstMonth + 2;
  const lastDay = new Date(Date.UTC(y, lastMonth, 0)).getUTCDate();
  return { from: businessDayStart(y, firstMonth, 1), to: businessDayEnd(y, lastMonth, lastDay), label };
}

function weekRange(now: Date, weekOffset: number, label: string) {
  const p = businessDateParts(now);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  const mondayOffset = (weekday + 6) % 7;
  const mondayTs = businessDayStart(p.year, p.month, p.day).getTime() - mondayOffset * DAY_MS + weekOffset * 7 * DAY_MS;
  return { from: new Date(mondayTs), to: new Date(mondayTs + 7 * DAY_MS - 1), label };
}

function relativeMonthParts(now: Date, offset: number): { y: number; m: number } {
  const p = businessDateParts(now);
  const d = new Date(Date.UTC(p.year, p.month - 1 + offset, 1));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 };
}

const TIME_KEYWORDS: Record<string, (now: Date) => { from: Date; to: Date; label: string }> = {
  今天: (now) => { const p = businessDateParts(now); return dayRange(p.year, p.month, p.day, "今天"); },
  昨天: (now) => {
    const p = businessDateParts(now);
    const s = new Date(businessDayStart(p.year, p.month, p.day).getTime() - DAY_MS);
    const sp = businessDateParts(s);
    return dayRange(sp.year, sp.month, sp.day, "昨天");
  },
  上周: (now) => weekRange(now, -1, "上周"),
  本周: (now) => weekRange(now, 0, "本周"),
  上月: (now) => { const { y, m } = relativeMonthParts(now, -1); return monthRange(y, m, "上月"); },
  本月: (now) => { const p = businessDateParts(now); return monthRange(p.year, p.month, "本月"); },
  上季度: (now) => { const p = businessDateParts(now); const q = Math.floor((p.month - 1) / 3) - 1; const d = new Date(Date.UTC(p.year, q * 3, 1)); return quarterRange(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3), "上季度"); },
  本季度: (now) => { const p = businessDateParts(now); return quarterRange(p.year, Math.floor((p.month - 1) / 3), "本季度"); },
  去年: (now) => { const y = businessDateParts(now).year - 1; return { from: businessDayStart(y, 1, 1), to: businessDayEnd(y, 12, 31), label: "去年" }; },
  今年: (now) => { const y = businessDateParts(now).year; return { from: businessDayStart(y, 1, 1), to: businessDayEnd(y, 12, 31), label: "今年" }; }
};

const AMOUNT_KEYWORDS: Record<string, { min?: number; max?: number; label: string }> = {
  小额: { max: 10000, label: "1万以下" },
  中等: { min: 10000, max: 100000, label: "1万-10万" },
  大额: { min: 100000, max: 1000000, label: "10万-100万" },
  巨额: { min: 1000000, label: "100万以上" }
};

const STATUS_KEYWORDS: Record<string, string[]> = {
  活跃: ["ACTIVE"],
  进行中: ["ACTIVE"],
  已完成: ["CLOSED"],
  已关闭: ["CLOSED"],
  草稿: ["DRAFT"],
  待审批: ["DRAFT"]
};

const EXTRA_STATUS_WORDS = ["已开票", "已作废", "已红冲", "已驳回", "已确认", "已对账", "已回款", "已取消", "已退款", "待确认"];

function unitMultiplier(unit: string): number {
  if (unit === "亿") return 100_000_000;
  if (unit === "百万") return 1_000_000;
  if (unit === "万") return 10_000;
  if (unit === "千") return 1_000;
  return 1;
}

type AmountRange = NonNullable<ParsedQuery["amountRange"]>;

function parseAmountRange(query: string): AmountRange | undefined {
  const unitPat = "(万|千|百万|亿)";
  const range = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unitPat}\\s*(?:到|至|~|～|-)\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${unitPat})?`, "i").exec(query);
  if (range) {
    const u1 = range[2]!;
    const u2 = range[4] ?? u1;
    const min = Number(range[1]) * unitMultiplier(u1);
    const max = Number(range[3]) * unitMultiplier(u2);
    if (min <= max) return { min, max, label: `${range[1]}${u1}-${range[3]}${u2}` };
  }

  const prefixRules: Array<{ re: RegExp; mode: "GTE" | "GT" | "LTE" | "LT" }> = [
    { re: new RegExp(`(?:超过|大于|高于)\\s*(\\d+(?:\\.\\d+)?)\\s*${unitPat}`, "i"), mode: "GT" },
    { re: new RegExp(`(?:不少于|至少)\\s*(\\d+(?:\\.\\d+)?)\\s*${unitPat}`, "i"), mode: "GTE" },
    { re: new RegExp(`(?:低于|小于)\\s*(\\d+(?:\\.\\d+)?)\\s*${unitPat}`, "i"), mode: "LT" },
    { re: new RegExp(`(?:不超过|最多|至多)\\s*(\\d+(?:\\.\\d+)?)\\s*${unitPat}`, "i"), mode: "LTE" }
  ];
  for (const rule of prefixRules) {
    const m = rule.re.exec(query);
    if (!m) continue;
    const n = Number(m[1]) * unitMultiplier(m[2]!);
    if (rule.mode === "GT") return { min: n, exclusiveMin: true, label: `超过${m[1]}${m[2]}` };
    if (rule.mode === "GTE") return { min: n, label: `${m[1]}${m[2]}以上` };
    if (rule.mode === "LT") return { max: n, exclusiveMax: true, label: `低于${m[1]}${m[2]}` };
    return { max: n, label: `${m[1]}${m[2]}以下` };
  }

  const suffix = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unitPat}\\s*(以上|以下)`, "i").exec(query);
  if (suffix) {
    const n = Number(suffix[1]) * unitMultiplier(suffix[2]!);
    return suffix[3] === "以上"
      ? { min: n, label: `${suffix[1]}${suffix[2]}以上` }
      : { max: n, label: `${suffix[1]}${suffix[2]}以下` };
  }

  const around = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unitPat}\\s*(?:左右|上下)`, "i").exec(query);
  if (around) {
    const center = Number(around[1]) * unitMultiplier(around[2]!);
    return { min: Math.round(center * 0.9), max: Math.round(center * 1.1), label: `${around[1]}${around[2]}左右(±10%)` };
  }

  const bare = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${unitPat}`, "i").exec(query);
  if (bare) {
    const n = Number(bare[1]) * unitMultiplier(bare[2]!);
    return { min: n, max: n, label: `${bare[1]}${bare[2]}` };
  }
  return undefined;
}

function parseQuarter(query: string, now: Date): { from: Date; to: Date; label: string } | undefined {
  const curYear = businessDateParts(now).year;
  let year = curYear;
  let q: number | undefined;
  const prefix = /(?:(\d{4})\s*年|(今年|去年|前年|明年))?\s*Q([1-4])/i.exec(query);
  if (prefix) {
    q = Number(prefix[3]);
    if (prefix[1]) year = Number(prefix[1]);
    else if (prefix[2] === "去年") year = curYear - 1;
    else if (prefix[2] === "前年") year = curYear - 2;
    else if (prefix[2] === "明年") year = curYear + 1;
  } else {
    const suffix = /Q([1-4])\s*(?:(\d{4})\s*年|(今年|去年|前年|明年))?/i.exec(query);
    if (suffix) {
      q = Number(suffix[1]);
      if (suffix[2]) year = Number(suffix[2]);
      else if (suffix[3] === "去年") year = curYear - 1;
      else if (suffix[3] === "前年") year = curYear - 2;
      else if (suffix[3] === "明年") year = curYear + 1;
    }
  }
  if (!q) return undefined;
  const lastMonth = q * 3;
  const lastDay = new Date(Date.UTC(year, lastMonth, 0)).getUTCDate();
  return {
    from: businessDayStart(year, lastMonth - 2, 1),
    to: businessDayEnd(year, lastMonth, lastDay),
    label: `${year}年Q${q}`
  };
}

function contractStatuses(query: string): string[] | undefined {
  const out: string[] = [];
  for (const [word, codes] of Object.entries(STATUS_KEYWORDS)) {
    if (query.includes(word)) out.push(...codes);
  }
  return out.length ? Array.from(new Set(out)) : undefined;
}

function invoiceStatuses(query: string): string[] | undefined {
  const map: Record<string, string> = {
    草稿: "DRAFT", 待审批: "PENDING_FINANCE", 已开票: "ISSUED", 已作废: "VOIDED",
    已红冲: "RED_FLUSHED", 已驳回: "REJECTED"
  };
  const out = Object.entries(map).filter(([w]) => query.includes(w)).map(([, s]) => s);
  return out.length ? Array.from(new Set(out)) : undefined;
}

function paymentStatuses(query: string): string[] | undefined {
  const map: Record<string, string> = {
    待确认: "PLANNED", 已确认: "CONFIRMED", 已对账: "RECONCILED",
    已回款: "CONFIRMED", 已退款: "REFUNDED", 已取消: "CANCELLED"
  };
  const out = Object.entries(map).filter(([w]) => query.includes(w)).map(([, s]) => s);
  return out.length ? Array.from(new Set(out)) : undefined;
}

export function parseNaturalLanguageQuery(query: string, now: Date = new Date()): ParsedQuery {
  const words = query.split(/[\s,，。！？、]+/).filter((w) => w.length > 0);
  let confidence = 0.5;
  let timeRange = parseQuarter(query, now);
  if (timeRange) {
    confidence += 0.2;
  } else {
    for (const keyword of Object.keys(TIME_KEYWORDS)) {
      if (query.includes(keyword)) {
        timeRange = TIME_KEYWORDS[keyword]!(now);
        confidence += 0.2;
        break;
      }
    }
  }
  if (!timeRange) {
    const yearMatch = /(\d{4})\s*年/.exec(query);
    if (yearMatch) {
      const y = Number(yearMatch[1]);
      timeRange = { from: businessDayStart(y, 1, 1), to: businessDayEnd(y, 12, 31), label: `${y}年` };
      confidence += 0.15;
    }
  }

  let amountRange = parseAmountRange(query);
  if (amountRange) confidence += 0.15;
  else {
    for (const [keyword, range] of Object.entries(AMOUNT_KEYWORDS)) {
      if (query.includes(keyword)) {
        amountRange = { ...range };
        confidence += 0.15;
        break;
      }
    }
  }

  const statusFilters = contractStatuses(query);
  if (statusFilters) confidence += 0.1;

  let category: SearchCategory | undefined;
  if (query.includes("客户") || query.includes("公司") || query.includes("单位")) category = "customer";
  else if (query.includes("合同") || query.includes("协议")) category = "contract";
  else if (query.includes("发票") || query.includes("开票")) category = "invoice";
  else if (query.includes("回款") || query.includes("收款")) category = "payment";
  if (category) confidence += 0.1;

  return {
    originalQuery: query,
    keywords: words,
    timeRange,
    amountRange,
    status: statusFilters,
    category,
    filters: {},
    confidence: Math.min(1, confidence)
  };
}

export type CategorySearchParams =
  | { category: "contract"; where: Record<string, unknown> }
  | { category: "customer"; where: Record<string, unknown> }
  | { category: "invoice"; where: Record<string, unknown> }
  | { category: "payment"; where: Record<string, unknown> }
  | { category: undefined; where: Record<string, unknown> };

export function toSearchParams(parsed: ParsedQuery): CategorySearchParams {
  switch (parsed.category) {
    case "customer": return { category: "customer", where: buildCustomerWhere(parsed) };
    case "invoice": return { category: "invoice", where: buildInvoiceWhere(parsed) };
    case "payment": return { category: "payment", where: buildPaymentWhere(parsed) };
    default: return { category: "contract", where: buildContractWhere(parsed) };
  }
}

function amountWhere(r: AmountRange | undefined): Record<string, number> | undefined {
  if (!r) return undefined;
  const out: Record<string, number> = {};
  if (r.min !== undefined) {
    out[r.exclusiveMin ? "gt" : "gte"] = r.min;
    if (r.max === undefined) return out;
  }
  if (r.max !== undefined) out[r.exclusiveMax ? "lt" : "lte"] = r.max;
  return Object.keys(out).length ? out : undefined;
}

function keywordOr(keywords: string[], fields: string[]): Array<{ OR: Array<Record<string, unknown>> }> {
  return keywords.map((kw) => ({ OR: fields.map((f) => ({ [f]: { contains: kw, mode: "insensitive" } })) }));
}

function buildContractWhere(parsed: ParsedQuery): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (parsed.timeRange) params.startDate = { gte: parsed.timeRange.from, lte: parsed.timeRange.to };
  const amount = amountWhere(parsed.amountRange);
  if (amount) params.totalAmount = amount;
  if (parsed.status?.length) params.status = { in: parsed.status };
  if (parsed.keywords.length > 0) params.OR = keywordOr(parsed.keywords, ["title", "contractNo", "customerName"]);
  return params;
}

function buildCustomerWhere(parsed: ParsedQuery): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (parsed.keywords.length > 0) params.OR = keywordOr(parsed.keywords, ["name", "code"]);
  return params;
}

function buildInvoiceWhere(parsed: ParsedQuery): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (parsed.timeRange) params.applyDate = { gte: parsed.timeRange.from, lte: parsed.timeRange.to };
  const amount = amountWhere(parsed.amountRange);
  if (amount) params.amount = amount;
  const statuses = invoiceStatuses(parsed.originalQuery);
  if (statuses) params.status = { in: statuses };
  if (parsed.keywords.length > 0) params.OR = keywordOr(parsed.keywords, ["invoiceNo", "applicationNo", "customerName"]);
  return params;
}

function buildPaymentWhere(parsed: ParsedQuery): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (parsed.timeRange) params.receivedAt = { gte: parsed.timeRange.from, lte: parsed.timeRange.to };
  const amount = amountWhere(parsed.amountRange);
  if (amount) params.amount = amount;
  const statuses = paymentStatuses(parsed.originalQuery);
  if (statuses) params.status = { in: statuses };
  if (parsed.keywords.length > 0) {
    params.OR = [
      ...parsed.keywords.map((kw) => ({ paymentNo: { contains: kw, mode: "insensitive" } })),
      ...parsed.keywords.map((kw) => ({ customer: { name: { contains: kw, mode: "insensitive" } } }))
    ];
  }
  return params;
}

export function extractResidualKeyword(query: string): string {
  let s = query;
  for (const kw of Object.keys(TIME_KEYWORDS)) s = s.split(kw).join(" ");
  s = s.replace(/(?:(?:\d{4}\s*年|今年|去年|前年|明年)\s*)?Q[1-4]/gi, " ");
  s = s.replace(/Q[1-4]\s*(?:\d{4}\s*年|今年|去年|前年|明年)?/gi, " ");
  s = s.replace(/\d{4}\s*年/g, " ");
  for (const kw of Object.keys(AMOUNT_KEYWORDS)) s = s.split(kw).join(" ");
  s = s.replace(/(?:超过|大于|高于|不少于|至少|低于|小于|不超过|最多|至多|约)?\s*\d+(?:\.\d+)?\s*(?:万|千|百万|亿)\s*(?:(?:到|至|~|～|-)\s*\d+(?:\.\d+)?\s*(?:万|千|百万|亿)?|以上|以下|左右|上下)?/g, " ");
  for (const kw of [...Object.keys(STATUS_KEYWORDS), ...EXTRA_STATUS_WORDS]) s = s.split(kw).join(" ");
  const categoryWords = ["客户", "公司", "单位", "合同", "协议", "发票", "开票", "回款", "收款"];
  for (const w of categoryWords) s = s.split(`的${w}`).join(" ");
  for (const w of categoryWords) s = s.split(w).join(" ");
  for (const w of ["帮我", "找", "查", "搜索", "查询", "一下", "所有", "全部", "给我", "请问"]) s = s.split(w).join(" ");
  return s
    .split(/[\s,，。！？、]+/)
    .map((tok) => tok.replace(/^的+/, ""))
    .filter((tok) => tok.length > 0)
    .join(" ")
    .trim();
}

export function getSearchSuggestions(query: string): string[] {
  const suggestions: string[] = [];
  const parsed = parseNaturalLanguageQuery(query);
  if (parsed.confidence < 0.5) {
    suggestions.push("试试：'找去年Q3的合同'");
    suggestions.push("试试：'大额合同'");
  }
  if (!parsed.timeRange) suggestions.push("添加时间条件：'本周'、'本月'、'Q3'");
  if (!parsed.category) suggestions.push("指定类别：'客户'、'合同'、'发票'、'回款'");
  return suggestions.slice(0, 3);
}
