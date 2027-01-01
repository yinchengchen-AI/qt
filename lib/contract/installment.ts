export function validateInstallmentPlanTotal(
  plan: unknown,
  totalAmount: number | string,
  opts?: { allowEmpty?: boolean },
): string | null {
  if (plan == null) return null;
  if (!Array.isArray(plan)) return "分期计划必须是数组";
  if (plan.length === 0) return opts?.allowEmpty ? null : "分期计划至少包含一期";

  let sumCents = 0;
  for (const item of plan) {
    if (typeof item !== "object" || item === null) return "分期每期金额须大于0";
    const amount = (item as { amount?: unknown }).amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
      return "分期每期金额须大于0";
    }
    sumCents += Math.round(amount * 100);
  }
  const total = Number(totalAmount);
  const totalCents = Math.round(total * 100);
  if (!Number.isFinite(total) || Math.abs(sumCents - totalCents) > 1) {
    return "分期计划金额合计须等于合同总额（容差0.01）";
  }
  return null;
}
