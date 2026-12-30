import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import type {InvoiceCreateInput, InvoiceUpdateInput} from "@/lib/validators/invoice";
import { Prisma } from "@prisma/client";
import { assertRecordWritable, parseStatusList } from "@/server/auth/ownership";
import { calcTaxBreakdown } from "@/lib/shared/money";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { computeRemainingPayableAmount, INVOICE_LIMIT_COUNTED_STATUSES } from "@/lib/invoice/amounts";
import { resolveAttachmentSnapshots } from "@/server/services/attachment/snapshot";

export async function listInvoices(
  user: SessionUser,
  params: { page: number; pageSize: number; keyword?: string; status?: string; contractId?: string; customerId?: string }
) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
  const { page, pageSize, keyword, status, contractId, customerId } = params;
  const statusList = parseStatusList(status);
  const where: Prisma.InvoiceWhereInput = {
    deletedAt: null,
    ...(statusList ? { status: { in: statusList } } : {}),
    ...(contractId ? { contractId } : {}),
    ...(customerId ? { customerId } : {}),
    ...(keyword ? { OR: [{ invoiceNo: { contains: keyword, mode: "insensitive" } }, { customerName: { contains: keyword, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.invoice.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.invoice.count({ where })
  ]);
  const occupiedByInvoice = await loadPaymentOccupiedByInvoice(rows.map((r) => r.id));
  const list = rows.map((r) => ({
    ...r,
    remainingPayableAmount: computeRemainingPayableAmount(r.amount, occupiedByInvoice.get(r.id) ?? 0),
  }));
  return { list, total, page, pageSize };
}

async function loadPaymentOccupiedByInvoice(invoiceIds: string[]): Promise<Map<string, number>> {
  if (invoiceIds.length === 0) return new Map();
  const agg = await prisma.payment.groupBy({
    by: ["invoiceId"],
    where: {
      invoiceId: { in: invoiceIds },
      deletedAt: null,
      OR: [
        { status: { in: ["CONFIRMED", "RECONCILED"] } },
        { status: "PLANNED", paymentNo: { not: { endsWith: "-PLANNED" } } },
      ],
    },
    _sum: { amount: true },
  });
  return new Map(agg.map((r) => [String(r.invoiceId), Number(r._sum.amount ?? 0)]));
}


export async function getInvoice(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.READ);
  const inv = await prisma.invoice.findFirst({
    where: { id, deletedAt: null },
    include: { contract: { select: { contractNo: true, ownerUserId: true } } }
  });
  if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
  // 平铺合同编号:Invoice 表只有 contractId,前端编辑页"合同编号"需要 contractNo 展示;
  // 同时带出 contract.ownerUserId,供前端对 SALES/EXPERT 做编辑/提交入口的 owner 判定 (与后端 assertRecordWritable 同口径)
  const { contract, ...rest } = inv;
  const occupied = await loadPaymentOccupiedByInvoice([inv.id]);
  return {
    ...rest,
    remainingPayableAmount: computeRemainingPayableAmount(inv.amount, occupied.get(inv.id) ?? 0),
    contractNo: contract.contractNo,
    contract: { contractNo: contract.contractNo, ownerUserId: contract.ownerUserId }
  };
}


export async function createInvoice(
  user: SessionUser,
  input: InvoiceCreateInput,
  options?: { force?: boolean; forceReason?: string },
) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.CREATE);
  // 完结补录旁路: 仅 ADMIN/FINANCE 可用, 用于 CLOSED 合同上补开发票
  // (与 createPayment 的 force 旁路同口径; 服务端二次校验角色, 防前端伪造 force=true)
  if (options?.force && user.roleCode !== "ADMIN" && user.roleCode !== "FINANCE") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员或财务可强制开票（force）", 403);
  }
  if (options?.force === true && !options.forceReason?.trim()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "force 模式下必须填写 forceReason 说明", 400);
  }
  return prisma.$transaction(async (tx) => {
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
    // 发票号唯一性预校验:DB @unique 覆盖软删行, 预校验同口径查全量 (不带 deletedAt 过滤),
    // 提前抛 422 友好信息, 避免撞库约束变 500
    const existingNo = await tx.invoice.findFirst({
      where: { invoiceNo: input.invoiceNo }
    });
    if (existingNo) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `发票号 ${input.invoiceNo} 已被使用`, 422);
    }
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
        invoiceNo: input.invoiceNo,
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
    if (options?.force === true) {
      await tx.invoiceAuditLog.create({
        data: {
          invoiceId: invoice.id,
          actorId: user.id,
          action: "FORCE_BACKFILL_CREATE",
          comment: options.forceReason?.trim().slice(0, 500)
        }
      });
    }
    // 解析附件: 内部已把临时附件 updateMany 绑到 invoiceId (Attachment.invoiceId 关系)
    // 同时把真实记录写回 JSON 快照, 详情页直接读 invoice.attachments
    const attachments = await resolveAttachmentSnapshots(input.attachments ?? [], "Invoice", invoice.id, tx);
    if ((input.attachments ?? []).length > 0) {
      await tx.invoice.update({ where: { id: invoice.id }, data: { attachments } });
    }
    return tx.invoice.findUnique({ where: { id: invoice.id } });
  });
}


export async function updateInvoice(user: SessionUser, id: string, input: InvoiceUpdateInput) {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.UPDATE);
  // 无条件查找: 读放开后越权写必须显式 403 (而非 owner 过滤出 404 掩盖存在性)
  const inv = await prisma.invoice.findFirst({
    where: { id, deletedAt: null },
    include: { contract: { select: { ownerUserId: true } } }
  });
  if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
  // 写守门: SALES/EXPERT 只能改自己合同下的发票 (非受限角色直接放行)
  assertRecordWritable(user, inv.contract?.ownerUserId, "发票");
  // 状态机门控: admin 任意态可改; 非 admin 仅 DRAFT 可改 (与 server/services/contract/crud.ts:248 一致)
  if (user.roleCode !== "ADMIN" && inv.status !== "DRAFT" && inv.status !== "REJECTED") {
    throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "当前状态不可修改", 403);
  }

  // 防御: 即使 schema 允许 partial(), service 层也显式丢弃不可更新字段, 防止 spread 时写进 DB
  const safeInput = { ...input } as Record<string, unknown>;
  delete safeInput.contractId;
  delete safeInput.invoiceNo;
  delete safeInput.status;
  delete safeInput.customerId;
  delete safeInput.customerName;
  delete safeInput.applicantUserId;
  delete safeInput.createdById;
  delete safeInput.updatedById;

  let taxAmount = inv.taxAmount;
  let amountExcludingTax = inv.amountExcludingTax;
  const newAmount = safeInput.amount as number | undefined;
  const newTaxRate = safeInput.taxRate as number | undefined;
  if (newAmount !== undefined || newTaxRate !== undefined) {
    const r = calcTaxBreakdown(newAmount ?? inv.amount, newTaxRate ?? inv.taxRate);
    taxAmount = r.taxAmount;
    amountExcludingTax = r.amountExcludingTax;
  }

  return prisma.$transaction(async (tx) => {
    // P1-1: 改 amount 时重新跑 R-08, 防止"DRAFT 100 → 改 1000000 → 提交 → 财务开票"绕过合同总额
    if (newAmount !== undefined) {
      // 先锁合同行 (FOR UPDATE), 与 createInvoice / assertWithinContractLimit 同一序列化点,
      // 消除并发改金额的复检窗口
      const contracts = await tx.$queryRaw<Array<{ totalAmount: Prisma.Decimal }>>`
        SELECT "totalAmount" FROM "Contract" WHERE id = ${inv.contractId} FOR UPDATE`;
      const contract = contracts[0];
      if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
      // R-08 口径与 createInvoice 对齐 (含 PENDING_FINANCE), 排除自身
      const issued = await tx.invoice.aggregate({
        where: {
          contractId: inv.contractId,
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
      // P0-1: 改小金额时复检 R-11(per-invoice 累计回款 ≤ 发票金额)
      // 仅当 newAmount < inv.amount 时需要校验(升额时原回款 ≤ oldAmount < newAmount, R-11 自动满足)
      // 复检范围: 该发票关联的 PLANNED(手工, 排除开票时系统预建 -PLANNED 后缀) +
      //   CONFIRMED + RECONCILED; 系统预建 PLANNED 已在下方 updateMany 同步到 newAmount
      // 复检时机: 在 autoAdjustPlannedPayment 之前, 避免回滚/二次提交
      // TOL: 来自外层 (line 199), 统一使用 MONEY_TOLERANCE
      if (new Prisma.Decimal(newAmount.toString()).lessThan(inv.amount.toString())) {
        const paymentSum = await tx.payment.aggregate({
          where: {
            invoiceId: id,
            deletedAt: null,
            OR: [
              { status: { in: ["CONFIRMED", "RECONCILED"] } },
              // 手工 PLANNED 计入, 系统预建 -PLANNED 不计入(下方会 updateMany 同步)
              { status: "PLANNED", paymentNo: { not: { endsWith: "-PLANNED" } } }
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
    const attachments = input.attachments
      ? await resolveAttachmentSnapshots(input.attachments, "Invoice", id, tx)
      : undefined;
    let updated;
    try {
      updated = await tx.invoice.update({
        // 状态门控原子化: 事务外 :142 的读只是友好预判, 真正的门控在这里——
        // 非 admin 带 status 条件更新, 并发下 DRAFT→他态后这里撞 P2025
        where: user.roleCode === "ADMIN" ? { id } : { id, status: { in: ["DRAFT", "REJECTED"] } },
        data: {
          ...(safeInput as InvoiceUpdateInput),
          applyDate: input.applyDate ? new Date(input.applyDate) : undefined,
          expectedIssueDate: input.expectedIssueDate ? new Date(input.expectedIssueDate) : undefined,
          dueDate: input.dueDate ? new Date(input.dueDate) : undefined,
          amount: newAmount,
          taxRate: newTaxRate,
          taxAmount,
          amountExcludingTax,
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
    if (newAmount !== undefined) {
      // 系统预建 PLANNED 回款 (issue 时按发票全额自动创建, paymentNo 以 -PLANNED 结尾) 是旧金额快照,
      // 改金额后同步; 手工登记的 PLANNED 不动 (用户自己负责)
      await tx.payment.updateMany({
        where: { invoiceId: id, status: "PLANNED", paymentNo: { endsWith: "-PLANNED" }, deletedAt: null },
        data: { amount: newAmount, updatedById: user.id }
      });
    }
    return updated;
  });
}

// 状态机：submit / issue / reject / void / red-flush
// 主体改走 server/services/status-machine.ts:runTransitionInTx, 复杂副作用(自动建 PLANNED Payment / 自动退款)
// 在 transition 之后在同一个 tx 内执行. 5 个 arm 的状态迁移分别传 from / to, 状态不匹配保留原
// ENTITY_IMMUTABLE 403 错误码(同原代码).
