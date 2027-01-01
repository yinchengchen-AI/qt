import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import type {InvoiceCreateInput, InvoiceUpdateInput} from "@/lib/validators/invoice";
import { Prisma } from "@prisma/client";
import { assertRecordWritable, parseStatusList } from "@/server/auth/ownership";
import { nextBusinessNo } from "@/server/db/sequence";
import { calcTaxBreakdown } from "@/lib/shared/money";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import {
  computeRemainingPayableAmount,
  computeUnpaidInvoiceAmount,
  INVOICE_LIMIT_COUNTED_STATUSES,
} from "@/lib/invoice/amounts";
import { assertTrustedLegacyAttachments, resolveAttachmentSnapshots } from "@/server/services/attachment/snapshot";
import { manualPlannedPaymentWhere } from "@/lib/payment/policy";
import { audit } from "@/server/audit";
import { isInvoiceNumberUniqueConflict } from "@/server/services/invoice/unique-conflict";
import { parseFlexibleBoundary } from "@/server/services/statistics/period";
import {
  computeEffectivePaidMap,
  getEffectivePaidByInvoiceIds,
  getInvoiceOccupiedByInvoiceIds,
} from "@/server/services/payment/allocation";

const INVOICE_AUDIT_FIELDS = [
  "invoiceType", "titleType", "titleName", "amount", "taxRate", "taxAmount",
  "amountExcludingTax", "applyDate", "expectedIssueDate", "dueDate", "taxNo",
  "bankName", "bankAccount", "address", "phone", "remark", "attachments",
] as const;

function toAuditJson(v: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(v ?? null));
}

function buildInvoiceDiff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const f of INVOICE_AUDIT_FIELDS) {
    const bv = toAuditJson(before[f]);
    const av = toAuditJson(after[f]);
    if (JSON.stringify(bv) !== JSON.stringify(av)) {
      // 税号/银行账号仅记录“是否变更”，不在审计 JSON 中复制完整敏感串
      const mask = f === "taxNo" || f === "bankAccount";
      b[f] = mask ? (before[f] ? "***" : null) : bv;
      a[f] = mask ? (after[f] ? "***" : null) : av;
    }
  }
  return Object.keys(a).length > 0 ? { b, a } : null;
}

function nullableText(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const t = v.trim();
  return t === "" ? null : t;
}

export async function listInvoices(
  user: SessionUser,
  params: {
    page: number;
    pageSize: number;
    keyword?: string;
    status?: string;
    contractId?: string;
    customerId?: string;
    // 发票类型筛选 (2A 列表筛选对齐)
    invoiceType?: string;
    // 实际开票日范围: 东八区起止日 (to 含结束日全天); 非法字符串由 parseFlexibleBoundary 抛 400
    actualIssueDateFrom?: string;
    actualIssueDateTo?: string;
  }
) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
  const { page, pageSize, keyword, status, contractId, customerId, invoiceType, actualIssueDateFrom, actualIssueDateTo } = params;
  const statusList = parseStatusList(status);
  const issueFrom = actualIssueDateFrom ? parseFlexibleBoundary(actualIssueDateFrom, false) : undefined;
  const issueTo = actualIssueDateTo ? parseFlexibleBoundary(actualIssueDateTo, true) : undefined;
  const where: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    ...(statusList ? { status: { in: statusList } } : {}),
    ...(contractId ? { contractId } : {}),
    ...(customerId ? { customerId } : {}),
    ...(invoiceType ? { invoiceType } : {}),
    ...(issueFrom || issueTo
      ? { actualIssueDate: { ...(issueFrom ? { gte: issueFrom } : {}), ...(issueTo ? { lte: issueTo } : {}) } }
      : {}),
    ...(keyword ? {
      OR: [
        { invoiceNo: { contains: keyword, mode: "insensitive" } },
        { applicationNo: { contains: keyword, mode: "insensitive" } },
        // 合同号命中 (简报要求"按合同号搜索"; 与导出同源, 列表/导出一致)
        { contract: { contractNo: { contains: keyword, mode: "insensitive" } } },
        { customerName: { contains: keyword, mode: "insensitive" } },
        { contract: { customer: { name: { contains: keyword, mode: "insensitive" }, deletedAt: null } } },
      ],
    } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.invoice.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.invoice.count({ where })
  ]);
  const occupiedByInvoice = await loadPaymentOccupiedByInvoice(rows.map((r) => r.id));
  const contractIds = [...new Set(rows.map((r) => r.contractId))];
  const contracts = contractIds.length
    ? await prisma.contract.findMany({ where: { id: { in: contractIds } }, select: { id: true, contractNo: true } })
    : [];
  const contractNoMap = new Map(contracts.map((c) => [c.id, c.contractNo]));
  const list = rows.map((r) => ({
    ...r,
    contractNo: contractNoMap.get(r.contractId) ?? "",
    remainingPayableAmount: computeRemainingPayableAmount(r.amount, occupiedByInvoice.get(r.id) ?? 0),
  }));
  return { list, total, page, pageSize };
}

async function loadPaymentOccupiedByInvoice(invoiceIds: string[]): Promise<Map<string, Prisma.Decimal>> {
  return getInvoiceOccupiedByInvoiceIds(prisma, invoiceIds);
}

async function loadConfirmedPaidByInvoice(invoiceIds: string[]): Promise<Map<string, Prisma.Decimal>> {
  return getEffectivePaidByInvoiceIds(prisma, invoiceIds);
}


export async function getInvoice(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
  const inv = await prisma.invoice.findFirst({
    where: { id, deletedAt: null },
    include: {
      contract: { select: { contractNo: true, ownerUserId: true } },
      linkedInvoice: { select: { id: true, invoiceNo: true, applicationNo: true, amount: true, status: true } },
      redFlushInverse: { select: { id: true, invoiceNo: true, applicationNo: true, amount: true, status: true } },
      auditLogs: { orderBy: [{ at: "desc" }, { id: "desc" }], take: 50 },
    }
  });
  if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
  // 平铺合同编号:Invoice 表只有 contractId,前端编辑页"合同编号"需要 contractNo 展示;
  // 同时带出 contract.ownerUserId,供前端对 SALES/EXPERT 做编辑/提交入口的 owner 判定 (与后端 assertRecordWritable 同口径)
  const { contract, ...rest } = inv;
  const [occupied, confirmedPaid, paymentCandidates] = await Promise.all([
    loadPaymentOccupiedByInvoice([inv.id]),
    loadConfirmedPaidByInvoice([inv.id]),
    // 同时包含直接挂票回款与通过分摊指向本票的回款；最终每张回款展示对本票的真实贡献而非全额重复展示
    prisma.payment.findMany({
      where: {
        deletedAt: null,
        OR: [{ invoiceId: inv.id }, { allocations: { some: { invoiceId: inv.id } } }],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
      select: {
        id: true, paymentNo: true, amount: true, status: true, receivedAt: true,
        method: true, bankRefNo: true, recorderUserId: true, createdAt: true,
        invoiceId: true, allocations: { select: { invoiceId: true, amount: true } },
      },
    }),
  ]);
  const paidDec = confirmedPaid.get(inv.id) ?? new Prisma.Decimal(0);
  const relatedPayments = paymentCandidates
    .map((p) => {
      const share = computeEffectivePaidMap([{ invoiceId: p.invoiceId, amount: p.amount, allocations: p.allocations }]).get(inv.id);
      if (!share || share.lessThanOrEqualTo(0)) return null;
      return {
        id: p.id, paymentNo: p.paymentNo, amount: p.amount, status: p.status, receivedAt: p.receivedAt,
        method: p.method, bankRefNo: p.bankRefNo, recorderUserId: p.recorderUserId, createdAt: p.createdAt,
        allocatedAmount: share.toDecimalPlaces(2).toNumber(),
        paymentAmount: p.amount.toDecimalPlaces(2).toNumber(),
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .slice(0, 100);
  const actorIds = [...new Set(inv.auditLogs.map((l) => l.actorId))];
  const actors = actorIds.length
    ? await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } })
    : [];
  const actorNameById = new Map(actors.map((u) => [u.id, u.name]));
  return {
    ...rest,
    payments: relatedPayments,
    remainingPayableAmount: computeRemainingPayableAmount(inv.amount, occupied.get(inv.id) ?? 0),
    confirmedPaidAmount: paidDec.toDecimalPlaces(2).toNumber(),
    unpaidAmount: computeUnpaidInvoiceAmount(inv.amount, paidDec),
    contractNo: contract.contractNo,
    contract: { contractNo: contract.contractNo, ownerUserId: contract.ownerUserId },
    auditLogs: inv.auditLogs.map((l) => ({
      id: l.id,
      action: l.action,
      comment: l.comment,
      at: l.at.toISOString(),
      actorId: l.actorId,
      actorName: actorNameById.get(l.actorId) ?? "",
    })),
  };
}


export async function createInvoice(
  user: SessionUser,
  input: InvoiceCreateInput,
  options?: { force?: boolean; forceReason?: string },
) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.CREATE);
  if (input.invoiceType === "VAT_SPECIAL" && input.titleType === "PERSONAL") {
    throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "个人抬头不可开增值税专用发票", 422);
  }
  assertTrustedLegacyAttachments(input.attachments ?? [], null);
  // 完结补录旁路: 仅 ADMIN/FINANCE 可用, 用于 CLOSED 合同上补开发票
  // (与 createPayment 的 force 旁路同口径; 服务端二次校验角色, 防前端伪造 force=true)
  if (options?.force && user.roleCode !== "ADMIN" && user.roleCode !== "FINANCE") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员或财务可强制开票（force）", 403);
  }
  if (options?.force === true && !options.forceReason?.trim()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "force 模式下必须填写 forceReason 说明", 400);
  }
  try {
    return await prisma.$transaction(async (tx) => {
    // 先锁合同行 (SELECT ... FOR UPDATE 序列化同一合同的并发开票), 消除 R-08 "先 SUM 后 INSERT" 的 TOCTOU 竞态。
    // 用 raw FOR UPDATE 而非 dummy UPDATE, 避免顺带刷新合同 updatedAt 造成污染。
    // 锁行无条件; SALES/EXPERT 只能在自己合同上开票的守门在锁到行后由 assertRecordWritable 显式 403。
    const contracts = await tx.$queryRaw<Array<{
      id: string; contractNo: string; status: string; totalAmount: Prisma.Decimal; customerId: string; customerName: string; ownerUserId: string;
    }>>`
      SELECT id, "contractNo", status, "totalAmount", "customerId", "customerName", "ownerUserId"
      FROM "Contract"
      WHERE id = ${input.contractId} AND "deletedAt" IS NULL
      FOR UPDATE`;
    const contract = contracts[0];
    if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
    assertRecordWritable(user, contract.ownerUserId, "发票");
    if (contract.status !== "ACTIVE") {
      // 旁路: ADMIN/FINANCE + force + CLOSED 合同允许补开发票
      // (其它状态如 DRAFT 不允许, 防止误操作)
      const canBypass =
        options?.force === true &&
        (user.roleCode === "ADMIN" || user.roleCode === "FINANCE") &&
        contract.status === "CLOSED";
      if (!canBypass) {
        throw new ApiError(
          ERROR_CODES.CONTRACT_STATUS_INVALID,
          `合同 ${contract.contractNo} 当前状态 ${contract.status}，不可开票（须 ACTIVE${options?.force ? "，或 admin/财务 force + CLOSED" : ""}）`,
          422
        );
      }
    }
    // R-08：累计开票不能超合同总额 (P2-1: 与 R-11/R-12 一致, 加 0.01 元容差)
    // R-08 口径含 PENDING_FINANCE (此前漏掉, 发票提交后即"隐身"可无限超额)
    const issued = await tx.invoice.aggregate({
      where: { contractId: contract.id, status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] }, deletedAt: null },
      _sum: { amount: true }
    });
    // 用 Prisma.Decimal 比较，避免 JS number 浮点失真
    const issuedAmt = new Prisma.Decimal(issued._sum.amount?.toString() ?? "0");
    const contractTotal = new Prisma.Decimal(contract.totalAmount.toString());
    const TOL = MONEY_TOLERANCE;
    if (issuedAmt.plus(input.amount.toString()).greaterThan(contractTotal.plus(TOL))) {
      throw new ApiError(
        ERROR_CODES.INVOICE_OVER_LIMIT,
        `累计开票 ¥${issuedAmt.toFixed(2)}，本次 ¥${input.amount.toFixed(2)}，将超过合同总额 ¥${contract.totalAmount}`,
        422
      );
    }
    // 正式发票号可省略 (申请单号 applicationNo 由系统生成); 显式传时 trim 后写入 (向后兼容)
    const trimmedInvoiceNo = input.invoiceNo?.trim() || null;
    // 发票号唯一性预校验:部分唯一索引覆盖软删行, 预校验同口径查全量 (不带 deletedAt 过滤),
    // 提前抛 422 友好信息, 避免撞库约束变 500; invoiceNo 为空时不查重 (null 不占用正式号)
    if (trimmedInvoiceNo) {
      const existingNo = await tx.invoice.findFirst({
        where: { invoiceNo: trimmedInvoiceNo }
      });
      if (existingNo) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `发票号 ${trimmedInvoiceNo} 已被使用`, 422);
      }
    }
    // 申请单号: 事务内生成 (随业务事务回滚, 不外泄序号), 全表唯一非空
    const applicationNo = await nextBusinessNo("INVOICE", undefined, tx);
    // force 模式下追加审计标记到 remark, 方便后续筛查所有 force 补开的发票
    // (即使 force=true 也加标记, 与 createPayment 口径一致: 操作是否带 force 可追溯)
    const baseRemark = input.remark ?? "";
    const finalRemark =
      options?.force === true
        ? `[FORCE_BACKFILL:${options.forceReason?.trim().slice(0, 200) ?? "n/a"}] ${baseRemark}`.trim()
        : baseRemark || null;
    const { taxAmount, amountExcludingTax } = calcTaxBreakdown(input.amount, input.taxRate);
    const invoice = await tx.invoice.create({
      data: {
        invoiceNo: trimmedInvoiceNo,
        applicationNo,
        contractId: contract.id,
        customerId: contract.customerId,
        customerName: contract.customerName,
        invoiceType: input.invoiceType,
        amount: input.amount,
        taxRate: input.taxRate,
        taxAmount,
        amountExcludingTax,
        applyDate: new Date(input.applyDate),
        expectedIssueDate: input.expectedIssueDate ? new Date(input.expectedIssueDate) : null,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        titleType: input.titleType,
        titleName: input.titleName,
        taxNo: input.taxNo ?? null,
        bankName: input.bankName ?? null,
        bankAccount: input.bankAccount ?? null,
        address: input.address ?? null,
        phone: input.phone ?? null,
        remark: finalRemark,
        attachments: [] as unknown as Prisma.InputJsonValue,
        status: "DRAFT",
        applicantUserId: user.id,
        createdById: user.id,
        updatedById: user.id
      }
    });
    // force 补开写 InvoiceAuditLog (审计真源, remark 里的 FORCE_BACKFILL 标记只是展示层冗余,
    // remark 可被编辑而审计日志不可变; 模式同 action.ts 的 RED_FLUSH)
    await tx.invoiceAuditLog.create({
      data: {
        invoiceId: invoice.id,
        actorId: user.id,
        action: options?.force === true ? "FORCE_BACKFILL_CREATE" : "CREATE",
        after: toAuditJson({
          invoiceNo: invoice.invoiceNo,
          contractId: invoice.contractId,
          invoiceType: invoice.invoiceType,
          amount: invoice.amount.toString(),
          taxRate: invoice.taxRate.toString(),
          status: invoice.status,
          titleName: invoice.titleName,
        }),
        comment: options?.force === true ? options.forceReason?.trim().slice(0, 500) : null
      }
    });
    // 解析附件: 内部已把临时附件 updateMany 绑到 invoiceId (Attachment.invoiceId 关系)
    // 同时把真实记录写回 JSON 快照, 详情页直接读 invoice.attachments
    const attachments = await resolveAttachmentSnapshots(input.attachments ?? [], "Invoice", invoice.id, tx, user.id);
    if ((input.attachments ?? []).length > 0) {
      await tx.invoice.update({ where: { id: invoice.id }, data: { attachments } });
    }
    await audit(tx, {
      actorId: user.id,
      action: "INVOICE_CREATE",
      entity: "Invoice",
      entityId: invoice.id,
      after: toAuditJson({
        invoiceNo: invoice.invoiceNo,
        contractId: invoice.contractId,
        customerId: invoice.customerId,
        invoiceType: invoice.invoiceType,
        amount: invoice.amount,
        taxRate: invoice.taxRate,
        taxAmount: invoice.taxAmount,
        amountExcludingTax: invoice.amountExcludingTax,
        status: invoice.status,
        titleType: invoice.titleType,
        titleName: invoice.titleName,
        dueDate: invoice.dueDate,
        force: options?.force === true,
        forceReason: options?.force === true ? options.forceReason?.trim().slice(0, 500) : undefined,
      }),
    });
    return tx.invoice.findUnique({ where: { id: invoice.id } });
    });
  } catch (e) {
    // 并发下撞正式号部分唯一索引/申请单号唯一约束 → 友好 422, 不外泄 500;
    // 只映射发票号/申请单号目标, 事务内其他表 (Payment/Sequence 等) 的 P2002 原样抛出
    if (isInvoiceNumberUniqueConflict(e)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "发票号或申请单号已被使用", 422);
    }
    throw e;
  }
}


export async function updateInvoice(user: SessionUser, id: string, input: InvoiceUpdateInput) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.UPDATE);
  // 事务外预检只用于快速反馈；权威状态、归属、金额门控都在事务内行锁后重读。
  const inv = await prisma.invoice.findFirst({
    where: { id, deletedAt: null },
    include: { contract: { select: { ownerUserId: true } } }
  });
  if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
  assertRecordWritable(user, inv.contract?.ownerUserId, "发票");
  if (inv.status !== "DRAFT" && inv.status !== "REJECTED") {
    throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "仅草稿或已驳回发票可编辑；已开票发票请走红冲，待审发票请先撤回", 403);
  }

  if (input.invoiceType === "VAT_SPECIAL" && input.titleType === "PERSONAL") {
    throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "个人抬头不可开增值税专用发票", 422);
  }

  const newAmount = input.amount;
  const newTaxRate = input.taxRate;

  return prisma.$transaction(async (tx) => {
    // 锁顺序与 createInvoice / confirmPayment 一致：先合同、后发票，避免并发反向死锁。
    const contracts = await tx.$queryRaw<Array<{ totalAmount: Prisma.Decimal }>>`
      SELECT "totalAmount" FROM "Contract" WHERE id = ${inv.contractId} AND "deletedAt" IS NULL FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
    const contract = contracts[0];
    if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);

    const current = await tx.invoice.findFirst({
      where: { id, deletedAt: null },
      include: { contract: { select: { ownerUserId: true } } },
    });
    if (!current) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
    assertRecordWritable(user, current.contract?.ownerUserId, "发票");
    if (current.status !== "DRAFT" && current.status !== "REJECTED") {
      throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "仅草稿或已驳回发票可编辑；已开票发票请走红冲，待审发票请先撤回", 403);
    }

    const effectiveType = input.invoiceType ?? current.invoiceType;
    const effectiveTitleType = input.titleType ?? current.titleType;
    if (effectiveType === "VAT_SPECIAL" && effectiveTitleType === "PERSONAL") {
      throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "个人抬头不可开增值税专用发票", 422);
    }

    const r = newAmount !== undefined || newTaxRate !== undefined
      ? calcTaxBreakdown(newAmount ?? current.amount, newTaxRate ?? current.taxRate)
      : { taxAmount: current.taxAmount, amountExcludingTax: current.amountExcludingTax };
    const taxAmount = r.taxAmount;
    const amountExcludingTax = r.amountExcludingTax;

    if (newAmount !== undefined) {
      const issued = await tx.invoice.aggregate({
        where: {
          contractId: current.contractId,
          status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] },
          deletedAt: null,
          NOT: { id }
        },
        _sum: { amount: true }
      });
      const issuedAmt = new Prisma.Decimal(issued._sum.amount?.toString() ?? "0");
      const contractTotal = new Prisma.Decimal(contract.totalAmount.toString());
      const TOL = MONEY_TOLERANCE;
      if (issuedAmt.plus(newAmount.toString()).greaterThan(contractTotal.plus(TOL))) {
        throw new ApiError(
          ERROR_CODES.INVOICE_OVER_LIMIT,
          `已开票/草稿 ¥${issuedAmt.toFixed(2)}，本次 ¥${newAmount.toFixed(2)}，将超过合同总额 ¥${contract.totalAmount}`,
          422
        );
      }
      // 改小金额时复检 R-11（已确认/已对账 + 手工在途 PLANNED，不含系统预建计划）
      if (new Prisma.Decimal(newAmount.toString()).lessThan(current.amount.toString())) {
        const paymentSum = await tx.payment.aggregate({
          where: {
            invoiceId: id,
            deletedAt: null,
            OR: [
              { status: { in: ["CONFIRMED", "RECONCILED"] } },
              manualPlannedPaymentWhere(),
            ]
          },
          _sum: { amount: true }
        });
        const sumAmt = new Prisma.Decimal(paymentSum._sum.amount?.toString() ?? "0");
        if (sumAmt.greaterThan(new Prisma.Decimal(newAmount.toString()).plus(TOL))) {
          throw new ApiError(
            ERROR_CODES.PAYMENT_OVER_INVOICE,
            `该发票已关联回款 ¥${sumAmt.toFixed(2)}，超过新金额 ¥${newAmount.toFixed(2)}（容差 ¥${TOL.toFixed(2)}）`,
            422
          );
        }
      }
    }
    if (input.attachments !== undefined) assertTrustedLegacyAttachments(input.attachments, current.attachments);
    const attachments = input.attachments !== undefined
      ? await resolveAttachmentSnapshots(input.attachments, "Invoice", id, tx, user.id)
      : undefined;
    const nullableDate = (v: string | null | undefined) =>
      v === undefined ? undefined : v === null ? null : new Date(v);

    let updated;
    try {
      updated = await tx.invoice.update({
        where: { id, status: { in: ["DRAFT", "REJECTED"] } },
        data: {
          invoiceType: input.invoiceType,
          titleType: input.titleType,
          titleName: input.titleName,
          amount: newAmount,
          taxRate: newTaxRate,
          taxAmount,
          amountExcludingTax,
          applyDate: input.applyDate ? new Date(input.applyDate) : undefined,
          expectedIssueDate: nullableDate(input.expectedIssueDate),
          dueDate: nullableDate(input.dueDate),
          taxNo: nullableText(input.taxNo),
          bankName: nullableText(input.bankName),
          bankAccount: nullableText(input.bankAccount),
          address: nullableText(input.address),
          phone: nullableText(input.phone),
          remark: nullableText(input.remark),
          attachments,
          updatedById: user.id
        }
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025") {
        throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "当前状态不可修改", 403);
      }
      throw e;
    }

    const diff = buildInvoiceDiff(
      current as unknown as Record<string, unknown>,
      updated as unknown as Record<string, unknown>,
    );
    if (diff) {
      await audit(tx, {
        actorId: user.id,
        action: "INVOICE_UPDATE",
        entity: "Invoice",
        entityId: id,
        before: diff.b,
        after: diff.a,
      });
      await tx.invoiceAuditLog.create({
        data: {
          invoiceId: id,
          actorId: user.id,
          action: "UPDATE",
          before: diff.b as Prisma.InputJsonValue,
          after: diff.a as Prisma.InputJsonValue,
        },
      });
    }
    return updated;
  });
}

// 状态机：submit / issue / reject / void / red-flush
// 主体改走 server/services/status-machine.ts:runTransitionInTx, 复杂副作用(自动建 PLANNED Payment)
// 在 transition 之后在同一个 tx 内执行. 5 个 arm 的状态迁移分别传 from / to, 状态不匹配保留原
// ENTITY_IMMUTABLE 403 错误码(同原代码).
