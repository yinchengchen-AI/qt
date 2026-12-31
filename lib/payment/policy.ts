import type { Prisma } from "@prisma/client";

export const PAYMENT_ORIGIN = {
  MANUAL: "MANUAL",
  SYSTEM_INVOICE_PLAN: "SYSTEM_INVOICE_PLAN",
  FORCE_BACKFILL: "FORCE_BACKFILL",
} as const;
export type PaymentOrigin = (typeof PAYMENT_ORIGIN)[keyof typeof PAYMENT_ORIGIN];

/** 兼容历史只按 -PLANNED 后缀标识的系统预建行（含未跑回填脚本时的测试直接插行）。 */
export function isSystemPlanPayment(p: { origin?: string | null; paymentNo?: string | null }): boolean {
  return p.origin === PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN || Boolean(p.paymentNo?.endsWith("-PLANNED"));
}

/**
 * 手工在途计划（占新回款可登记额度，但不计入已收）：排除系统预建计划。
 * 兼容 origin 与历史 -PLANNED 后缀双重判定。
 */
export function manualPlannedPaymentWhere(): Prisma.PaymentWhereInput {
  return {
    status: "PLANNED",
    paymentNo: { not: { endsWith: "-PLANNED" } },
    NOT: { origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN },
  };
}

/** 系统预建计划行查询条件（用于收尾、取消等）。 */
export function systemPlanPaymentWhere(): Prisma.PaymentWhereInput {
  return {
    status: "PLANNED",
    OR: [
      { origin: PAYMENT_ORIGIN.SYSTEM_INVOICE_PLAN },
      { paymentNo: { endsWith: "-PLANNED" } },
    ],
  };
}
