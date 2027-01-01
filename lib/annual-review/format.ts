const NUMBER_FORMATTER = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

export function formatAmountParts(amount: number): { value: string; unit: "亿元" | "万元" | "元" } {
  const abs = Math.abs(amount);
  if (abs >= 100_000_000) return { value: NUMBER_FORMATTER.format(amount / 100_000_000), unit: "亿元" };
  if (abs >= 10_000) return { value: NUMBER_FORMATTER.format(amount / 10_000), unit: "万元" };
  return { value: NUMBER_FORMATTER.format(amount), unit: "元" };
}

export function formatWanCompact(amount: number): string {
  return `${NUMBER_FORMATTER.format(amount / 10_000)}万`;
}

export function formatShare(value: number): string {
  return `${Number(value.toFixed(2))}%`;
}
