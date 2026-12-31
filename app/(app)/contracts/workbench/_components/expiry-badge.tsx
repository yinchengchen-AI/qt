"use client";
import { Tag } from "antd";
import { businessDaysUntilEnd } from "@/lib/contract/schedule";

export function expiryTone(endDate: string | Date | null | undefined): {
  color: string;
  label: string;
} {
  if (!endDate) return { color: "default", label: "—" };
  const days = businessDaysUntilEnd(new Date(endDate));
  if (days < 0) return { color: "red", label: `逾期 ${Math.abs(days)} 天` };
  if (days === 0) return { color: "orange", label: "今天到期" };
  if (days <= 7) return { color: "orange", label: `${days} 天后到期` };
  if (days <= 30) return { color: "gold", label: `${days} 天后到期` };
  return { color: "green", label: `${days} 天后到期` };
}

/** 到期天数标签: 红=逾期, 橙=7 天内, 黄=30 天内, 绿=安全 */
export function ExpiryBadge({ endDate }: { endDate?: string | Date | null }) {
  const tone = expiryTone(endDate);
  return <Tag color={tone.color}>{tone.label}</Tag>;
}
