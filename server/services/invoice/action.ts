import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import type {InvoiceActionInput} from "@/lib/validators/invoice";
import { Prisma } from "@prisma/client";
import { nextBusinessNo } from "@/server/db/sequence";
import { audit } from "@/server/audit";

import {assertRecordWritable} from "@/server/auth/ownership";
import { runTransitionInTx } from "@/server/services/status-machine";
import { runWithKickScope } from "@/server/notifications/kick-scope";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { INVOICE_LIMIT_COUNTED_STATUSES } from "@/lib/invoice/amounts";
import { PAYMENT_ORIGIN } from "@/lib/payment/policy";
import { isInvoiceNumberUniqueConflict } from "@/server/services/invoice/unique-conflict";

// R-08 复检 (DESIGN-v3.md:393 要求 submit/issue 环节执行):
// 确认累计开票 (含本票, 本票在 DRAFT/PENDING_FINANCE 口径内) ≤ 合同总额。
// 堵住 "提交后隐身" 与 "并发绕过" 两类超额路径——创建环节的校验在这些场景下不可靠。
async function assertWithinContractLimit(
  tx: Prisma.TransactionClient,
  inv: { id: string; contractId: string; amount?: Prisma.Decimal | string | number },
  opts?: { includeSelf?: boolean }
): Promise<void> {
  // 先锁合同行 (FOR UPDATE), 序列化同一合同的并发 submit/issue 复检——
  // 外层事务默认 ReadCommitted, 只 aggregate 不锁会让两张 DRAFT 并发 submit 双双通过
  const contracts = await tx.$queryRaw<Array<{ totalAmount: Prisma.Decimal; contractNo: string }>>`
    SELECT "totalAmount", "contractNo" FROM "Contract" WHERE id = ${inv.contractId} FOR UPDATE`;
  const contract = contracts[0];
  if (!contract) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  const issued = await tx.invoice.aggregate({
    where: { contractId: inv.contractId, status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] }, deletedAt: null },
    _sum: { amount: true }
  });
  let issuedAmt = new Prisma.Decimal(issued._sum.amount?.toString() ?? "0");
  if (opts?.includeSelf && inv.amount !== undefined) {
    issuedAmt = issuedAmt.plus(inv.amount.toString());
  }
  const contractTotal = new Prisma.Decimal(contract.totalAmount.toString());
  // 本票已在口径内, 无需再加; 只校验当前累计未超额
  if (issuedAmt.greaterThan(contractTotal.plus(MONEY_TOLERANCE))) {
    throw new ApiError(
      ERROR_CODES.INVOICE_OVER_LIMIT,
      `累计开票 ¥${issuedAmt.toFixed(2)} 已超过合同总额 ¥${contract.totalAmount}，不可继续`,
      422
    );
  }
}

// 红冲票 (负数票) 判定: amount < 0, 或存在其它发票的 linkedInvoiceId 指向它 (原票红冲后互指)。
// 红冲票不可再作废/再红冲, 否则净额自洽被破坏 (原票 RED_FLUSHED 计 +A、负票 VOIDED 不计 → 虚增)。
async function assertNotRedFlushTicket(
  tx: Prisma.TransactionClient,
  inv: { id: string; amount: Prisma.Decimal },
  verb: string
): Promise<void> {
  const linked = await tx.invoice.findFirst({ where: { linkedInvoiceId: inv.id }, select: { id: true } });
  if (new Prisma.Decimal(inv.amount.toString()).lessThan(0) || linked) {
    throw new ApiError(ERROR_CODES.FORBIDDEN, `红冲票不可${verb}`, 403);
  }
}

// 专票资料门 (Task 1): 增值税专用发票必须有合规税号且不得为个人抬头。
// 放在状态迁移 precondition 内校验事务内最新行 (并发安全), 草稿允许暂缺资料。
// 税号规则: 15/17/18/20 位字母数字 (大小写均可), trim 后判定。
function assertVatSpecialInfo(current: { invoiceType: string; titleType: string; taxNo: string | null }): void {
  if (current.invoiceType !== "VAT_SPECIAL") return;
  if (current.titleType === "PERSONAL") {
    throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "个人抬头不可开增值税专用发票", 422);
  }
  const taxNo = (current.taxNo ?? "").trim();
  if (![15, 17, 18, 20].includes(taxNo.length) || !/^[A-Za-z0-9]+$/.test(taxNo)) {
    throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "增值税专用发票须填写 15/17/18/20 位字母数字税号", 422);
  }
}

// 发票作废/红冲时批量取消该发票的 PLANNED 回款:
// 逐笔写 OperationLog (此前 updateMany 无审计), 并过滤 deletedAt。
async function cancelPlannedPayments(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  actorId: string
): Promise<void> {
  const planned = await tx.payment.findMany({
    where: { invoiceId, status: "PLANNED", deletedAt: null },
    select: { id: true }
  });
  if (planned.length === 0) return;
  await tx.payment.updateMany({
    where: { id: { in: planned.map((p) => p.id) } },
    data: { status: "CANCELLED", confirmedAt: null, updatedById: actorId }
  });
  for (const p of planned) {
    await audit(tx, {
      actorId,
      action: "PAYMENT_CANCEL",
      entity: "Payment",
      entityId: p.id,
      before: { status: "PLANNED" },
      after: { status: "CANCELLED" }
    });
  }
}

export async function invoiceAction(user: SessionUser, id: string, input: InvoiceActionInput): Promise<Record<string, unknown>> {
  requirePermission(user.roleCode, RESOURCE.INVOICE, ACTION.UPDATE);
  try {
    return await runWithKickScope(() => prisma.$transaction(async (tx) => {
    const commonLoad = (t: typeof tx) => t.invoice.findFirst({
      where: { id, deletedAt: null },
      include: { contract: { select: { ownerUserId: true } } },
    });
    const requireFinance = () => {
      if (user.roleCode !== "FINANCE" && user.roleCode !== "ADMIN") {
        throw new ApiError(ERROR_CODES.FORBIDDEN, `仅财务可${input.action === "issue" ? "开票" : input.action === "reject" ? "驳回" : input.action === "void" ? "作废" : "红冲"}`, 403);
      }
    };
    const mismatch = { code: ERROR_CODES.ENTITY_IMMUTABLE, status: 403 } as const;

    if (input.action === "submit") {
      // 读放开后 submit 是 SALES 可达的写入口: 无条件查找 + 显式 owner 守门 403
      const pre = await commonLoad(tx);
      if (!pre) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
      assertRecordWritable(user, pre.contract?.ownerUserId, "发票");
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["DRAFT"],
        to: "PENDING_FINANCE",
        precondition: (current, t) => {
          assertVatSpecialInfo(current);
          return assertWithinContractLimit(t, current);
        },
        audit: () => ({ actorId: user.id, action: "INVOICE_SUBMIT", before: { status: "DRAFT" }, after: { status: "PENDING_FINANCE" } }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 DRAFT 可提交(目标: ${to})` },
      });
      return result.updated as unknown as Record<string, unknown>;
    }

    if (input.action === "withdraw") {
      // 实务: 提交后发现填错, 财务处理前申请人(或管理员)可撤回修改 (PENDING_FINANCE -> DRAFT)
      // 权限与 submit 同口径: 受限角色按合同 owner 守门, admin 兜底
      const pre = await commonLoad(tx);
      if (!pre) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
      assertRecordWritable(user, pre.contract?.ownerUserId, "发票");
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["PENDING_FINANCE"],
        to: "DRAFT",
        audit: () => ({ actorId: user.id, action: "INVOICE_WITHDRAW", before: { status: "PENDING_FINANCE" }, after: { status: "DRAFT" } }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 PENDING_FINANCE 可撤回(目标: ${to})` },
      });
      return result.updated as unknown as Record<string, unknown>;
    }

    if (input.action === "resubmit") {
      // 实务: 被驳回后业务修改正确, 重新提交 (REJECTED -> PENDING_FINANCE)
      // 权限与 submit 同口径; 重提时本票从"不计额度(REJECTED)"回到"占额度(PENDING_FINANCE)",
      // precondition 复检 R-08 且显式计入本票金额 (编辑驳回票期间可能已开其它票)
      const pre = await commonLoad(tx);
      if (!pre) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
      assertRecordWritable(user, pre.contract?.ownerUserId, "发票");
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["REJECTED"],
        to: "PENDING_FINANCE",
        precondition: (current, t) => {
          assertVatSpecialInfo(current);
          return assertWithinContractLimit(t, current, { includeSelf: true });
        },
        audit: () => ({ actorId: user.id, action: "INVOICE_RESUBMIT", before: { status: "REJECTED" }, after: { status: "PENDING_FINANCE" } }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 REJECTED 可重新提交(目标: ${to})` },
      });
      return result.updated as unknown as Record<string, unknown>;
    }

    if (input.action === "issue") {
      requireFinance();
      const inv = await commonLoad(tx);
      if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
      // R-09: 电子发票号 20 位
      const providedNo = input.invoiceNo?.trim();
      if (input.invoiceNo !== undefined && !providedNo) {
        throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "发票号不能为空", 422);
      }
      // 正式号 fallback: 入参优先, 其次票面已存 invoiceNo (创建期可缺省为 null, 两者皆空则 422)
      const invoiceNo = providedNo || (inv.invoiceNo ?? "").trim();
      if (!invoiceNo) throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "发票号不能为空", 422);
      if (invoiceNo.length > 50) throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "发票号不超过 50 字", 422);
      if ((inv.invoiceType === "VAT_ELECTRONIC" || inv.invoiceType === "ELEC_NORMAL") && !/^\d{20}$/.test(invoiceNo)) {
        throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "电子发票号必须 20 位数字", 422);
      }

      const issueTime = input.actualIssueDate ? new Date(input.actualIssueDate) : new Date();
      if (Number.isNaN(issueTime.getTime()) || issueTime.getTime() > Date.now() + 30_000) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "实际开票时间不能晚于当前时间", 400);
      }
      const data: Record<string, unknown> = {
        actualIssueDate: issueTime,
        financeUserId: user.id,
        reviewComment: input.reason ?? null,
      };
      if (invoiceNo !== inv.invoiceNo) {
        // 改票号前做唯一性预校验 (排除自身); DB @unique 覆盖软删行, 同口径查全量
        const dup = await tx.invoice.findFirst({ where: { invoiceNo, NOT: { id: inv.id } } });
        if (dup) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `发票号 ${invoiceNo} 已被使用`, 422);
        data.invoiceNo = invoiceNo;
      }
      const before = { status: inv.status, invoiceNo: inv.invoiceNo };
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["PENDING_FINANCE"],
        to: "ISSUED",
        precondition: (current, t) => {
          assertVatSpecialInfo(current);
          return assertWithinContractLimit(t, current);
        },
        extraData: () => data,
        audit: () => ({ actorId: user.id, action: "INVOICE_ISSUE", before, after: { status: "ISSUED", invoiceNo } }),
        // 站内信通知申请人: 发票已开具
        event: async (current) => ({
          type: "INVOICE_ISSUED",
          payload: { invoiceId: current.id, invoiceNo, amount: Number(current.amount) },
          receivers: [current.applicantUserId],
        }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 PENDING_FINANCE 可开票(目标: ${to})` },
      });
      if (result.result === "DONE") {
        // 预创建 PLANNED Payment
        await tx.payment.create({
          data: {
            paymentNo: `${await nextBusinessNo("PAYMENT")}-PLANNED`,
            origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN,
            customerId: inv.customerId,
            contractId: inv.contractId,
            invoiceId: inv.id,
            amount: inv.amount,
            receivedAt: new Date(),
            method: "BANK_TRANSFER",
            status: "PLANNED",
            recorderUserId: user.id,
            remark: `开票预创建（发票 ${invoiceNo}）`,
            createdById: user.id,
            updatedById: user.id,
          },
        });
      }
      return result.updated as unknown as Record<string, unknown>;
    }

    if (input.action === "reject") {
      requireFinance();
      const reason = (input.reason ?? "").trim();
      if (!reason) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "驳回发票需填写原因", 400);
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["PENDING_FINANCE"],
        to: "REJECTED",
        extraData: () => ({ financeUserId: user.id, reviewComment: reason }),
        audit: () => ({ actorId: user.id, action: "INVOICE_REJECT", before: { status: "PENDING_FINANCE" }, after: { status: "REJECTED", reason } }),
        // 站内信通知申请人: 发票被驳回 (含原因)
        event: async (current) => ({
          type: "INVOICE_REJECTED",
          // 正式号可空: 展示退化为申请单号, 文案永不出现 "null"
          payload: { invoiceId: current.id, invoiceNo: current.invoiceNo || current.applicationNo, reason },
          receivers: [current.applicantUserId],
        }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 PENDING_FINANCE 可驳回(目标: ${to})` },
      });
      return result.updated as unknown as Record<string, unknown>;
    }

    if (input.action === "void") {
      requireFinance();
      const inv = await commonLoad(tx);
      if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
      await assertNotRedFlushTicket(tx, inv, "作废");
      const today = new Date();
      const issueDate = inv.actualIssueDate ?? today;
      if (today.getTime() - new Date(issueDate).getTime() > 24 * 60 * 60 * 1000) {
        throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "距实际开票时间已超过 24 小时，不可作废；请走红冲", 403);
      }
      // P1-3: 作废需填 reason (合规要求)
      const reason = (input.reason ?? "").trim();
      if (!reason) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "作废发票需填写原因", 400);
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["ISSUED"],
        to: "VOIDED",
        extraData: () => ({ reviewComment: reason, financeUserId: user.id }),
        audit: () => ({ actorId: user.id, action: "INVOICE_VOID", before: { status: "ISSUED" }, after: { status: "VOIDED", reason } }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 ISSUED 可作废(目标: ${to})` },
      });
      if (result.result === "DONE") {
        // 仅取消未确认的 PLANNED 回款计划（逐笔审计）；
        // 已 CONFIRMED/RECONCILED 的是真实已收资金，绝不能因发票作废直接改写为 REFUNDED。
        await cancelPlannedPayments(tx, id, user.id);
      }
      return result.updated as unknown as Record<string, unknown>;
    }

    if (input.action === "red-flush") {
      requireFinance();
      const inv = await commonLoad(tx);
      if (!inv) throw new ApiError(ERROR_CODES.NOT_FOUND, "发票不存在", 404);
      await assertNotRedFlushTicket(tx, inv, "再红冲");
      // P1-3: 红冲需填 reason
      const reason = (input.reason ?? "").trim();
      if (!reason) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "红冲发票需填写原因", 400);
      // 显式红冲号优先；默认号优先沿用申请单号，超长时改用原发票 ID 的有界唯一前缀。
      const suffix = Date.now().toString();
      const maxPrefix = 50 - "RED-".length - 1 - suffix.length;
      const defaultPrefix = inv.applicationNo.length <= maxPrefix
        ? inv.applicationNo
        : (inv.id.slice(-maxPrefix) || inv.applicationNo.slice(0, maxPrefix));
      const redNo = input.redInvoiceNo?.trim() || input.invoiceNo?.trim() || `RED-${defaultPrefix}-${suffix}`;
      if (redNo.length > 50) throw new ApiError(ERROR_CODES.INVOICE_INFO_INVALID, "红冲发票号不超过 50 字", 422);
      // 正式号部分唯一索引覆盖软删行, 预校验同口径查全量
      const dupRed = await tx.invoice.findFirst({ where: { invoiceNo: redNo }, select: { id: true } });
      if (dupRed) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `发票号 ${redNo} 已被使用`, 422);
      // 先建负数记录 (与原代码一致: redFlush 必须在 update 前创建, 以便 linkedInvoiceId 互指)
      const negative = await tx.invoice.create({
        data: {
          invoiceNo: redNo,
          // 红冲票也有自己的申请单号 (全表非空唯一), 复用东八区业务序号
          applicationNo: await nextBusinessNo("INVOICE", undefined, tx),
          contractId: inv.contractId,
          customerId: inv.customerId,
          customerName: inv.customerName,
          invoiceType: inv.invoiceType,
          amount: new Prisma.Decimal(inv.amount).negated(),
          taxRate: inv.taxRate,
          taxAmount: new Prisma.Decimal(inv.taxAmount).negated(),
          amountExcludingTax: new Prisma.Decimal(inv.amountExcludingTax).negated(),
          applyDate: new Date(),
          actualIssueDate: new Date(),
          titleType: inv.titleType,
          titleName: inv.titleName,
          taxNo: inv.taxNo,
          bankName: inv.bankName,
          bankAccount: inv.bankAccount,
          address: inv.address,
          phone: inv.phone,
          status: "ISSUED",
          applicantUserId: user.id,
          financeUserId: user.id,
          remark: `红冲:${reason}`,
          linkedInvoiceId: inv.id,
          createdById: user.id,
          updatedById: user.id,
        },
      });
      const result = await runTransitionInTx(tx, {
        entity: "Invoice",
        loadInTx: commonLoad,
        from: ["ISSUED"],
        to: "RED_FLUSHED",
        extraData: () => ({ reviewComment: reason, financeUserId: user.id, linkedInvoiceId: negative.id }),
        audit: () => ({ actorId: user.id, action: "INVOICE_RED_FLUSH", before: { status: "ISSUED" }, after: { status: "RED_FLUSHED", negativeId: negative.id, reason } }),
        mismatchError: { ...mismatch, message: (_c, to) => `仅 ISSUED 可红冲(目标: ${to})` },
      });
      if (result.result === "DONE") {
        // 取消未确认的 PLANNED 回款计划；已实收资金保持不动（客户可能只需换票、款项留抵或后续重开抵扣），
        // 若确需退款由财务在回款单上显式执行 refund 并填写实际退款原因，不能由红冲隐式抹账。
        await cancelPlannedPayments(tx, inv.id, user.id);
        // 写 InvoiceAuditLog (设计文档要求的 red-flush 专用审计日志)
        await tx.invoiceAuditLog.create({ data: { invoiceId: inv.id, actorId: user.id, action: "RED_FLUSH", comment: `→ ${negative.id}` } });
      }
      if (result.updated) return { original: result.updated, redFlush: negative };
    }

    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "未知动作", 400);
    }));
  } catch (e) {
    // 并发下撞正式号部分唯一索引/申请单号唯一约束 → 友好 422, 不外泄 500;
    // 只映射发票号/申请单号目标, 事务内其他表的 P2002 原样抛出
    if (isInvoiceNumberUniqueConflict(e)) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "发票号或申请单号已被使用", 422);
    }
    throw e;
  }
}

