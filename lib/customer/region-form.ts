import type { DivisionNode } from "@/lib/shared/china-divisions";

/** 在区划树里按 code 路径解出对应 label；任一级找不到返回 null。 */
export function labelsForDivisionCodes(tree: DivisionNode[], codes: string[]): string[] | null {
  if (!Array.isArray(codes) || codes.length === 0) return null;
  const labels: string[] = [];
  let level: DivisionNode[] | undefined = tree;
  for (const code of codes) {
    const node: DivisionNode | undefined = level?.find((n) => n.value === code);
    if (!node) return null;
    labels.push(node.label);
    level = node.children;
  }
  return labels;
}

/** 编辑回显：按历史省/市/区/镇街 label 逐层找 code。 */
export function codesForDivisionLabels(labels: Array<string | null | undefined>, tree: DivisionNode[]): string[] {
  const wanted = labels.filter((v): v is string => Boolean(v && v.trim()));
  if (wanted.length === 0) return [];
  const codes: string[] = [];
  let level: DivisionNode[] | undefined = tree;
  for (const label of wanted) {
    const node: DivisionNode | undefined = level?.find((n) => n.label === label);
    if (!node) break;
    codes.push(node.value);
    level = node.children;
  }
  return codes;
}

/**
 * 区域变更时只替换地址开头的旧区域前缀，保留用户补充的门牌/楼栋后缀。
 * 若地址不以旧区域开头（用户完全自定义），保持原文不动。
 */
export function mergeRegionIntoAddress(
  currentAddress: string | null | undefined,
  previousLabels: Array<string | null | undefined>,
  nextLabels: string[]
): string {
  const nextPrefix = nextLabels.filter(Boolean).join("");
  const current = (currentAddress ?? "").trim();
  if (!current) return nextPrefix;

  const prevLabels = previousLabels.filter((v): v is string => Boolean(v && v.trim()));
  for (let len = prevLabels.length; len >= 1; len--) {
    const prefix = prevLabels.slice(0, len).join("");
    if (prefix && current.startsWith(prefix)) {
      return nextPrefix + current.slice(prefix.length);
    }
  }
  return current;
}
