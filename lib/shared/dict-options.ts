// 纯函数：全量字典 label 解析与表单 Select 已停用当前值展示保护
// 不依赖 React / 浏览器 API，服务端与客户端组件均可引用。

export function resolveDictLabel(
  code: string | null | undefined,
  labelMap: Record<string, string>,
  fallback?: (c: string) => string
): string {
  if (!code) return "—";
  return labelMap[code] ?? fallback?.(code) ?? code;
}

export function withInactiveCurrentOption<T extends { value: string; label: string; disabled?: boolean }>(
  options: T[],
  currentValue: string | undefined | null,
  labelMap: Record<string, string>
): T[] {
  if (!currentValue) return options;
  if (options.some((o) => o.value === currentValue)) return options;
  const label = labelMap[currentValue];
  if (!label) return options;
  return [...options, { value: currentValue, label: `${label}（已停用）`, disabled: true } as T];
}

export function appendDisabledOptionToGroups<G extends { options: Array<{ value: string; label: string; disabled?: boolean }> }>(
  groups: G[],
  labelMap: Record<string, string>,
  currentValue: string | null | undefined
): G[] {
  if (!currentValue) return groups;
  if (groups.some((g) => g.options.some((o) => o.value === currentValue))) return groups;
  const label = labelMap[currentValue];
  if (!label) return groups;

  const inactiveOption = { value: currentValue, label: `${label}（已停用）`, disabled: true };
  if (groups.length === 0) {
    return [{ options: [inactiveOption] }] as unknown as G[];
  }
  return [
    { ...groups[0]!, options: [...groups[0]!.options, inactiveOption] },
    ...groups.slice(1)
  ];
}
