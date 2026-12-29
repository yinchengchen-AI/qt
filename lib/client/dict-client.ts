"use client";
import { useEffect, useState } from "react";
import useSWR, { mutate } from "swr";

type DictItem = { code: string; label: string };
const cache = new Map<string, DictItem[]>();

async function fetchDict(category: string): Promise<DictItem[]> {
  const res = await fetch(`/api/dictionaries?category=${encodeURIComponent(category)}`, {
    credentials: "include"
  });
  const j = await res.json();
  if (j.code !== 0) return [];
  return j.data as DictItem[];
}

async function loadDict(category: string): Promise<DictItem[]> {
  if (cache.has(category)) return cache.get(category)!;
  const data = await fetchDict(category);
  cache.set(category, data);
  return data;
}

export function useDict(category: string): DictItem[] {
  // 用 useState + useSWR 触发 fetch；初次返回 fallback，fetch 完成后通过 setState 触发重渲染
  const [data, setData] = useState<DictItem[]>(() => cache.get(category) ?? []);
  const { data: swrData } = useSWR(["dict", category], () => loadDict(category), {
    fallbackData: cache.get(category),
    revalidateOnMount: !cache.has(category)
  });
  useEffect(() => {
    if (swrData) {
      setData(swrData);
      cache.set(category, swrData);
    }
  }, [swrData, category]);
  return data;
}


export async function refreshDict(category: string) {
  cache.delete(category);
  const data = await fetchDict(category);
  cache.set(category, data);
  // 触发所有挂载中的 useDict(category) 用新数据重渲染 (SWR key 与 useDict 内部一致)
  await mutate(["dict", category], data, { revalidate: false });
  await mutate(["dict-label-map", category]);
}

export function useDictLabelMap(category: string): Record<string, string> {
  const { data } = useSWR<Record<string, string>>(
    category ? ["dict-label-map", category] : null,
    async () => {
      const res = await fetch(`/api/dictionaries?view=labelMap&category=${encodeURIComponent(category)}`, { credentials: "include" });
      const j = await res.json();
      return j.code === 0 && j.data ? (j.data as Record<string, string>) : {};
    },
    { revalidateOnFocus: false }
  );
  return data ?? {};
}


/**
 * 字典分组 helper: 把 category 下的字典按 'LEGACY-' 前缀切成 system / legacy 两组
 * 用于 SERVICE_TYPE 这种有 22 个旧条目的场景
 *
 * 直接产 antd Select 的 grouped options 形状: 内层 option 必须是 { value, label },
 * 不能是 { code, label } — 否则下拉能显示, 但选不中 (没有 value 写入 form)
 *
 * 返回: [{ label: '系统服务类型', options: [{value,label}, ...] }, { label: '历史服务类型 (FineUI)', options: [...] }]
 */
export function groupDictByLegacy(
  items: DictItem[],
  opts?: { systemLabel?: string; legacyLabel?: string }
): { label: string; options: { value: string; label: string }[] }[] {
  const toOpt = (d: DictItem) => ({ value: d.code, label: d.label });
  const system = items.filter((d) => !d.code.startsWith('LEGACY-')).map(toOpt);
  const legacy = items.filter((d) => d.code.startsWith('LEGACY-')).map(toOpt);
  const out: { label: string; options: { value: string; label: string }[] }[] = [];
  if (system.length > 0) out.push({ label: opts?.systemLabel ?? '系统服务类型', options: system });
  if (legacy.length > 0) out.push({ label: opts?.legacyLabel ?? '历史服务类型 (FineUI 迁移)', options: legacy });
  return out;
}
