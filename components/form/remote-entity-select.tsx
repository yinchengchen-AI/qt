"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Select, Spin } from "antd";
import { formatCurrency } from "@/lib/shared/format";

export type RemoteEntityKind = "customer" | "contract" | "invoice" | "user";

export type EntitySearchParams = {
  status?: string;
  contractId?: string;
  customerId?: string;
};

/** 纯函数：构造各实体远程搜索 URL，pageSize 严格控制在对应列表 schema 上限内。 */
export function buildEntitySearchUrl(entity: RemoteEntityKind, keyword: string, params?: EntitySearchParams): string {
  const qs = new URLSearchParams();
  qs.set("keyword", keyword.trim());
  if (entity === "invoice") {
    qs.set("pageSize", "100"); // invoiceListQuerySchema 上限 100
    qs.set("status", params?.status ?? "ISSUED");
    if (params?.contractId) qs.set("contractId", params.contractId);
  } else if (entity === "contract") {
    qs.set("pageSize", "50");
    if (params?.status) qs.set("status", params.status);
  } else if (entity === "customer") {
    qs.set("pageSize", "50");
  } else {
    qs.set("pageSize", "100");
    if (params?.status) qs.set("status", params.status);
  }
  return `/api/${entity === "user" ? "users" : entity === "invoice" ? "invoices" : `${entity}s`}?${qs.toString()}`;
}

type OptionItem = { value: string; label: string; raw?: Record<string, unknown> };

export function formatInvoiceOptionLabel(r: Record<string, unknown>): string {
  const remaining = r.remainingPayableAmount !== undefined
    ? ` · 未回 ${formatCurrency(Number(r.remainingPayableAmount))}`
    : "";
  const invoiceLabel = r.invoiceNo || r.applicationNo || "未开";
  return `${String(invoiceLabel)} · ${formatCurrency(Number(r.amount ?? 0))}${remaining}`;
}

type Props = {
  entity: RemoteEntityKind;
  value?: string;
  onChange?: (value: string | undefined) => void;
  placeholder?: string;
  allowClear?: boolean;
  disabled?: boolean;
  size?: "small" | "middle" | "large";
  style?: React.CSSProperties;
  params?: EntitySearchParams;
  fallbackLabel?: string;
  onRecordSelect?: (record: Record<string, unknown> | undefined) => void;
};

/** 受控远程搜索下拉：服务端过滤（filterOption=false），保留已选项 label，避免搜索后回显裸 ID。 */
export function RemoteEntitySelect({
  entity,
  value,
  onChange,
  placeholder,
  allowClear = true,
  disabled,
  size,
  style,
  params,
  fallbackLabel,
  onRecordSelect
}: Props) {
  const [keyword, setKeyword] = useState("");
  const [options, setOptions] = useState<OptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const knownOptionsRef = useRef(new Map<string, OptionItem>());
  const paramsKey = JSON.stringify(params ?? {});

  useEffect(() => {
    const timer = setTimeout(() => {
      const controller = new AbortController();
      setLoading(true);
      setError(null);
      (async () => {
        try {
          const url = buildEntitySearchUrl(entity, keyword, JSON.parse(paramsKey) as EntitySearchParams);
          const res = await fetch(url, { credentials: "include", signal: controller.signal });
          const j = await res.json();
          if (j.code !== 0) throw new Error(j.message || "加载选项失败");
          const rows = (j.data?.list ?? []) as Array<Record<string, unknown>>;
          const mapped: OptionItem[] = rows.map((r) => {
            if (entity === "customer") {
              return { value: String(r.id), label: `${String(r.name ?? "")}${r.code ? `（${String(r.code)}）` : ""}`, raw: r };
            }
            if (entity === "contract") {
              return { value: String(r.id), label: `${String(r.contractNo ?? "")} · ${String(r.title ?? "")}`, raw: r };
            }
            if (entity === "invoice") {
              return { value: String(r.id), label: formatInvoiceOptionLabel(r), raw: r };
            }
            return { value: String(r.id), label: `${String(r.name ?? "")}（${String(r.employeeNo ?? "")}）`, raw: r };
          });
          for (const item of mapped) knownOptionsRef.current.set(item.value, item);
          setOptions(mapped);
        } catch (e) {
          if (controller.signal.aborted) return;
          setError(e instanceof Error ? e.message : "加载失败");
          setOptions([]);
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      })();
      return () => controller.abort();
    }, 250);
    return () => clearTimeout(timer);
  }, [entity, keyword, paramsKey, reloadKey]);

  const mergedOptions = useMemo(() => {
    const base = options.map(({ value: v, label }) => ({ value: v, label }));
    if (value && !base.some((o) => o.value === value)) {
      const known = knownOptionsRef.current.get(value);
      base.unshift({ value, label: known?.label ?? fallbackLabel ?? value });
    }
    return base;
  }, [options, value, fallbackLabel]);

  return (
    <Select
      showSearch
      allowClear={allowClear}
      filterOption={false}
      value={value}
      onChange={(next) => {
        onChange?.(next ?? undefined);
        const selected = next ? knownOptionsRef.current.get(String(next)) : undefined;
        onRecordSelect?.(selected?.raw);
      }}
      onSearch={(kw) => setKeyword(kw)}
      onOpenChange={(open) => {
        if (open) setKeyword("");
      }}
      placeholder={error ? `加载失败（点击重试）` : placeholder ?? (entity === "invoice" ? "搜索申请单号/正式发票号" : undefined)}
      disabled={disabled}
      size={size}
      style={{ width: "100%", ...style }}
      options={mergedOptions}
      notFoundContent={loading ? <Spin size="small" /> : error ? (
        <a onClick={() => setReloadKey((k) => k + 1)}>加载失败，点击重试</a>
      ) : undefined}
    />
  );
}
