// 应收账龄/发票数据质量统计分析
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import { ownerViaContract } from "@/server/auth/ownership";
import { Prisma } from "@prisma/client";
import { DQ_AGING_EXCLUDED_CODES } from "@/lib/invoice/data-quality";
import { DQ_ISSUE_CODES, buildDqPlan, type DqIssueCode, type DqPlan } from "@/lib/invoice/data-quality";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { audit } from "@/server/audit";
import { randomUUID } from "node:crypto";

/** 读取指定发票中仍处于 OPEN 且应隔离的问题, 返回 invoiceId -> issueCodes。 */
export async function getOpenAgingExcludedIssues(
  invoiceIds: string[]
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (invoiceIds.length === 0) return map;

  const rows = await prisma.invoiceDataQualityIssue.findMany({
    where: {
      invoiceId: { in: invoiceIds },
      status: "OPEN",
      issueCode: { in: [...DQ_AGING_EXCLUDED_CODES] }
    },
    select: { invoiceId: true, issueCode: true }
  });

  for (const row of rows) {
    const codes = map.get(row.invoiceId) ?? [];
    codes.push(row.issueCode);
    map.set(row.invoiceId, codes);
  }
  return map;
}

export type InvoiceDataQualityQuery = {
  issueCode?: string;
  status?: "OPEN" | "RESOLVED";
  keyword?: string;
  page?: number;
  pageSize?: number;
};

export type InvoiceDataQualityItem = {
  id: string;
  issueCode: string;
  status: "OPEN" | "RESOLVED";
  detail: string | null;
  createdAt: string;
  resolvedAt: string | null;
  invoiceId: string;
  invoiceNo: string;
  customerName: string;
  contractNo: string | null;
  ownerName: string | null;
  amount: number;
  actualIssueDate: string | null;
  dueDate: string | null;
};

export type InvoiceDataQualitySummary = {
  openIssueCount: number;
  resolvedIssueCount: number;
  openInvoiceCount: number;
  openAmount: number;
};

function ownerIssueWhere(user: SessionUser): Prisma.InvoiceDataQualityIssueWhereInput {
  return {
    invoice: {
      deletedAt: null,
      ...(ownerViaContract(user) as Prisma.InvoiceWhereInput)
    }
  };
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function parseList(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

export async function getInvoiceDataQualityIssues(
  user: SessionUser,
  query: InvoiceDataQualityQuery = {}
) {
  requirePermission(user.roleCode, RESOURCE.STATISTICS, ACTION.READ);
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, query.pageSize ?? 20));
  const where: Prisma.InvoiceDataQualityIssueWhereInput = ownerIssueWhere(user);

  const issueCodes = parseList(query.issueCode);
  if (issueCodes) where.issueCode = { in: issueCodes };
  if (query.status) where.status = query.status;
  if (query.keyword?.trim()) {
    const keyword = query.keyword.trim();
    where.OR = [
      { invoice: { invoiceNo: { contains: keyword, mode: "insensitive" } } },
      { invoice: { applicationNo: { contains: keyword, mode: "insensitive" } } },
      { invoice: { customerName: { contains: keyword, mode: "insensitive" } } },
      { invoice: { contract: { contractNo: { contains: keyword, mode: "insensitive" } } } },
      { issueCode: { contains: keyword, mode: "insensitive" } },
      { detail: { contains: keyword, mode: "insensitive" } }
    ];
  }

  const [rows, total, summaryRows] = await Promise.all([
    prisma.invoiceDataQualityIssue.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        issueCode: true,
        status: true,
        detail: true,
        createdAt: true,
        resolvedAt: true,
        invoice: {
          select: {
            id: true,
            invoiceNo: true,
            applicationNo: true,
            customerName: true,
            amount: true,
            actualIssueDate: true,
            dueDate: true,
            contract: {
              select: {
                contractNo: true,
                owner: { select: { name: true, employeeNo: true } }
              }
            }
          }
        }
      }
    }),
    prisma.invoiceDataQualityIssue.count({ where }),
    prisma.invoiceDataQualityIssue.findMany({
      where: ownerIssueWhere(user),
      select: {
        issueCode: true,
        status: true,
        invoiceId: true,
        invoice: { select: { amount: true } }
      }
    })
  ]);

  const list: InvoiceDataQualityItem[] = rows.map((r) => ({
    id: r.id,
    issueCode: r.issueCode,
    status: r.status as "OPEN" | "RESOLVED",
    detail: r.detail,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    invoiceId: r.invoice.id,
    invoiceNo: r.invoice.invoiceNo || r.invoice.applicationNo,
    customerName: r.invoice.customerName,
    contractNo: r.invoice.contract?.contractNo ?? null,
    ownerName: r.invoice.contract?.owner?.name ?? null,
    amount: Number(r.invoice.amount),
    actualIssueDate: r.invoice.actualIssueDate?.toISOString() ?? null,
    dueDate: r.invoice.dueDate?.toISOString() ?? null
  }));

  let openIssueCount = 0;
  let resolvedIssueCount = 0;
  const openInvoiceIds = new Set<string>();
  let openAmount = 0;
  for (const s of summaryRows) {
    if (s.status === "OPEN") {
      openIssueCount += 1;
      openInvoiceIds.add(s.invoiceId);
    } else {
      resolvedIssueCount += 1;
    }
  }
  const openInvoiceAmount = new Map<string, number>();
  for (const s of summaryRows) {
    if (s.status !== "OPEN") continue;
    if (!openInvoiceAmount.has(s.invoiceId)) {
      openInvoiceAmount.set(s.invoiceId, Number(s.invoice.amount));
    }
  }
  for (const amount of openInvoiceAmount.values()) {
    openAmount = round2(openAmount + amount);
  }

  const summary: InvoiceDataQualitySummary = {
    openIssueCount,
    resolvedIssueCount,
    openInvoiceCount: openInvoiceIds.size,
    openAmount
  };

  return { list, total, summary };
}

// =====================================================
// 数据质量在线/脚本共用重分类治理（默认预览不写库，apply 原子落库并写审计）
// =====================================================

export type DqReclassifySummary = {
  apply: boolean;
  issueRows: number;
  affectedInvoices: number;
  byCode: Record<DqIssueCode, { count: number; amount: number }>;
  existingOpen: {
    issueRows: number;
    invoiceCount: number;
    byCode: Record<DqIssueCode, number>;
  };
  createCount: number;
  reopenCount: number;
  autoResolveCount: number;
  updateCount: number;
  unchangedCount: number;
};

function summarizeExistingOpen(existing: Array<{ invoiceId: string; issueCode: string; status: string }>): DqReclassifySummary["existingOpen"] {
  const byCode: Record<DqIssueCode, number> = {
    PENDING_INVOICE_NO: 0,
    NO_INVOICE_REQUIRED: 0,
    INVALID_AGING_DATE: 0,
    DUPLICATE_INVOICE_NO: 0,
  };
  const openInvoices = new Set<string>();
  let issueRows = 0;
  for (const item of existing) {
    if (item.status !== "OPEN" || !(DQ_ISSUE_CODES as readonly string[]).includes(item.issueCode)) continue;
    issueRows += 1;
    openInvoices.add(item.invoiceId);
    byCode[item.issueCode as DqIssueCode] += 1;
  }
  return { issueRows, invoiceCount: openInvoices.size, byCode };
}

function toSummary(
  apply: boolean,
  plan: DqPlan,
  existingOpen: DqReclassifySummary["existingOpen"],
): DqReclassifySummary {
  return {
    apply,
    issueRows: plan.issueRows,
    affectedInvoices: plan.affectedInvoices,
    byCode: plan.byCode,
    existingOpen,
    createCount: plan.createCount,
    reopenCount: plan.reopenCount,
    autoResolveCount: plan.autoResolveCount,
    updateCount: plan.updateCount,
    unchangedCount: plan.unchangedCount,
  };
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function loadDqPlanInput(db: Prisma.TransactionClient) {
  const [invoices, existing] = await Promise.all([
    db.invoice.findMany({
      where: { deletedAt: null, status: "ISSUED" },
      select: { id: true, invoiceNo: true, remark: true, actualIssueDate: true, dueDate: true, amount: true },
    }),
    db.invoiceDataQualityIssue.findMany({
      where: { issueCode: { in: [...DQ_ISSUE_CODES] } },
      select: { id: true, invoiceId: true, issueCode: true, status: true, detail: true, resolvedAt: true },
    }),
  ]);
  return { invoices, existing };
}

function isRetryableSerializationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; message?: string; meta?: unknown };
  if (candidate.code === "P2034" || candidate.code === "40001" || candidate.code === "40P01") return true;
  if (/could not serialize access|deadlock detected/i.test(candidate.message ?? "")) return true;
  const metaText = candidate.meta ? JSON.stringify(candidate.meta) : "";
  return /40001|40P01|could not serialize access|deadlock detected/i.test(metaText);
}

/** 低层执行器：不校验 session 权限（供在线 service 权限包装与受控 CLI 脚本共同调用），预览严格零写入。 */
export async function executeInvoiceDqReclassify(options: { apply: boolean; actorId: string }): Promise<DqReclassifySummary> {
  if (!options.apply) {
    const { invoices, existing } = await loadDqPlanInput(prisma);
    return toSummary(false, buildDqPlan(invoices, existing), summarizeExistingOpen(existing));
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        // apply 在事务内重新读取最新数据构建 plan，避免“预览后确认”期间发票变更导致陈旧写入
        const { invoices, existing } = await loadDqPlanInput(tx);
        const plan = buildDqPlan(invoices, existing);
        const existingOpen = summarizeExistingOpen(existing);
        const now = new Date();

        for (const group of chunks(plan.toCreate, 500)) {
          await tx.invoiceDataQualityIssue.createMany({
            data: group.map((c) => ({
              id: randomUUID(),
              invoiceId: c.invoiceId,
              issueCode: c.issueCode,
              detail: c.detail,
              status: "OPEN",
              resolvedAt: null,
              createdAt: now,
              updatedAt: now,
            })),
            skipDuplicates: true,
          });
        }
        for (const item of plan.reopenItems) {
          await tx.invoiceDataQualityIssue.updateMany({
            where: { id: item.id, status: "RESOLVED" },
            data: { status: "OPEN", resolvedAt: null, detail: item.detail, updatedAt: now },
          });
        }
        for (const group of chunks(plan.toResolveIds, 500)) {
          await tx.invoiceDataQualityIssue.updateMany({
            where: { id: { in: group }, status: "OPEN" },
            data: { status: "RESOLVED", resolvedAt: now, updatedAt: now },
          });
        }
        for (const item of plan.toUpdate) {
          await tx.invoiceDataQualityIssue.updateMany({
            where: { id: item.id, status: "OPEN" },
            data: { detail: item.detail, resolvedAt: null, updatedAt: now },
          });
        }

        await audit(tx, {
          actorId: options.actorId,
          action: "INVOICE_DQ_RECLASSIFY",
          entity: "InvoiceDataQualityIssue",
          entityId: options.actorId === "system" ? "SCRIPT" : "ONLINE_RECLASSIFY",
          before: { issueRows: existingOpen.issueRows, byCode: existingOpen.byCode },
          after: {
            issueRows: plan.issueRows,
            createCount: plan.createCount,
            reopenCount: plan.reopenCount,
            autoResolveCount: plan.autoResolveCount,
            updateCount: plan.updateCount,
          },
        });
        return toSummary(true, plan, existingOpen);
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 120000,
        maxWait: 10000,
      });
    } catch (error) {
      if (attempt < 2 && isRetryableSerializationError(error)) continue;
      throw error;
    }
  }
  throw new Error("unreachable");
}

/** 在线 service 包装：权限矩阵 INVOICE.UPDATE + ADMIN/FINANCE service 硬门。 */
export async function runInvoiceDqReclassify(
  user: SessionUser,
  options: { apply?: boolean } = {},
): Promise<DqReclassifySummary> {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.UPDATE);
  if (user.roleCode !== "FINANCE" && user.roleCode !== "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅财务或管理员可重新检测数据质量", 403);
  }
  return executeInvoiceDqReclassify({ apply: options.apply ?? false, actorId: user.id });
}
