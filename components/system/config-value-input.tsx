"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, InputNumber, Radio, Space, Switch, Table, Typography } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import type { ConfigSpec } from "@/lib/shared/system-config-schema";
import {
  nextCustomModelKey,
  parseDaysListInput,
  renameModelPriceKey,
  type ModelPriceValues,
} from "@/lib/shared/config-form";

export { parseDaysListInput } from "@/lib/shared/config-form";

export type ConfigValueInputProps = {
  spec: ConfigSpec;
  value: unknown;
  onChange: (next: unknown) => void;
  disabled?: boolean;
  onValidityChange?: (valid: boolean) => void;
};

/** antd 6.4 已废弃 Input/InputNumber 的 addonAfter，改用 Space + 文本展示单位避免运行时告警。 */
function UnitWrap({ unit, children }: { unit?: string; children: ReactNode }) {
  if (!unit) return <>{children}</>;
  return (
    <Space size={8} align="center">
      {children}
      <Typography.Text type="secondary">{unit}</Typography.Text>
    </Space>
  );
}

function toDaysText(value: unknown): string {
  return Array.isArray(value) ? value.join(", ") : "";
}

function DaysListField({ spec, value, onChange, disabled, onValidityChange }: ConfigValueInputProps) {
  const [text, setText] = useState(() => toDaysText(value));
  const valueJson = JSON.stringify(value ?? null);

  useEffect(() => {
    setText(toDaysText(value));
    // 仅在 value 内容变化（JSON 比较）时同步文本，避免打字中途被回写
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valueJson]);

  const parsed = parseDaysListInput(text);
  const valid = Boolean(parsed && parsed.length > 0);
  const invalid = !valid;
  const onValidityChangeRef = useRef(onValidityChange);
  onValidityChangeRef.current = onValidityChange;

  useEffect(() => {
    onValidityChangeRef.current?.(valid);
  }, [valid]);

  return (
    <div>
      <UnitWrap unit={spec.unit}>
        <Input
          value={text}
          disabled={disabled}
          status={invalid ? "error" : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const n = parseDaysListInput(text);
            if (n && n.length > 0) {
              onChange(n);
              setText(n.join(", "));
            }
          }}
          placeholder={spec.placeholder ?? "如 30, 7, 1"}
          style={{ width: 220 }}
        />
      </UnitWrap>
      <div style={{ fontSize: 12, color: invalid ? "#cf1322" : "rgba(0, 0, 0, 0.45)", marginTop: 4 }}>
        {invalid ? "请输入 1～5 个逗号分隔的 1～365 整数（不可为空）" : "逗号分隔 1～365 整数，最多 5 个档位"}
      </div>
    </div>
  );
}

export function ModelKeyInput({
  modelKey,
  disabled,
  onCommit,
}: {
  modelKey: string;
  disabled?: boolean;
  onCommit: (next: string) => boolean;
}) {
  const [text, setText] = useState(modelKey);
  useEffect(() => {
    setText(modelKey);
  }, [modelKey]);

  const commitText = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === modelKey) {
      setText(modelKey);
      return;
    }
    if (onCommit(trimmed)) setText(trimmed);
    else setText(modelKey);
  };

  return (
    <Input
      size="small"
      maxLength={64}
      disabled={disabled}
      value={text}
      status={text.trim() === "" ? "error" : undefined}
      style={{ minWidth: 140 }}
      placeholder="模型名称"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => commitText(text)}
      onPressEnter={(e) => e.currentTarget.blur()}
    />
  );
}

function toPriceMap(value: unknown): Record<string, ModelPriceValues> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, ModelPriceValues> = {};
  for (const [k, raw] of Object.entries(value as Record<string, unknown>)) {
    const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    out[k] = {
      cacheHit: row.cacheHit === undefined || row.cacheHit === null ? "" : String(row.cacheHit),
      cacheMiss: row.cacheMiss === undefined || row.cacheMiss === null ? "" : String(row.cacheMiss),
      completion: row.completion === undefined || row.completion === null ? "" : String(row.completion),
    };
  }
  return out;
}

type PriceTableRow = { rowId: string; modelKey: string } & ModelPriceValues;

function ModelPricesField({ spec, value, onChange, disabled }: ConfigValueInputProps) {
  const current = toPriceMap(value);
  const builtInKeys = new Set(Object.keys((spec.defaultValue ?? {}) as Record<string, unknown>));

  const updateField = (modelKey: string, field: keyof ModelPriceValues, fieldValue: string) => {
    const prevRow = current[modelKey] ?? { cacheHit: "", cacheMiss: "", completion: "" };
    onChange({
      ...current,
      [modelKey]: { ...prevRow, [field]: fieldValue },
    });
  };

  const renameKey = (oldKey: string, nextKey: string): boolean => {
    const next = renameModelPriceKey(current, oldKey, nextKey);
    if (!next) return false;
    if (next !== current) onChange(next);
    return true;
  };

  const removeRow = (modelKey: string) => {
    if (builtInKeys.has(modelKey)) return;
    onChange(Object.fromEntries(Object.entries(current).filter(([k]) => k !== modelKey)));
  };

  const addRow = () => {
    const key = nextCustomModelKey(current);
    const firstDefault = Object.values((spec.defaultValue ?? {}) as Record<string, ModelPriceValues>)[0];
    const basePrice: ModelPriceValues = firstDefault
      ? { ...firstDefault }
      : { cacheHit: "0", cacheMiss: "0", completion: "0" };
    onChange({ ...current, [key]: basePrice });
  };

  const dataSource: PriceTableRow[] = Object.entries(current).map(([modelKey, p], idx) => ({
    rowId: String(idx),
    modelKey,
    ...p,
  }));

  const columns: ColumnsType<PriceTableRow> = [
    {
      title: "模型名",
      dataIndex: "modelKey",
      width: 190,
      render: (_, r) => (
        <ModelKeyInput
          modelKey={r.modelKey}
          disabled={disabled || builtInKeys.has(r.modelKey)}
          onCommit={(next) => renameKey(r.modelKey, next)}
        />
      ),
    },
    {
      title: "缓存命中",
      dataIndex: "cacheHit",
      width: 130,
      render: (_, r) => (
        <Input
          size="small"
          style={{ width: 110 }}
          disabled={disabled}
          value={r.cacheHit}
          onChange={(e) => updateField(r.modelKey, "cacheHit", e.target.value)}
        />
      ),
    },
    {
      title: "缓存未命中",
      dataIndex: "cacheMiss",
      width: 130,
      render: (_, r) => (
        <Input
          size="small"
          style={{ width: 110 }}
          disabled={disabled}
          value={r.cacheMiss}
          onChange={(e) => updateField(r.modelKey, "cacheMiss", e.target.value)}
        />
      ),
    },
    {
      title: "输出单价",
      dataIndex: "completion",
      width: 130,
      render: (_, r) => (
        <Input
          size="small"
          style={{ width: 110 }}
          disabled={disabled}
          value={r.completion}
          onChange={(e) => updateField(r.modelKey, "completion", e.target.value)}
        />
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 76,
      render: (_, r) =>
        builtInKeys.has(r.modelKey) ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>内置</Typography.Text>
        ) : (
          <Button type="link" size="small" danger disabled={disabled} onClick={() => removeRow(r.modelKey)}>
            删除
          </Button>
        ),
    },
  ];

  return (
    <div style={{ width: "100%", maxWidth: 780 }}>
      <Table<PriceTableRow>
        size="small"
        rowKey="rowId"
        pagination={false}
        columns={columns}
        dataSource={dataSource}
        scroll={{ x: 656 }}
      />
      <Button size="small" icon={<PlusOutlined />} disabled={disabled} onClick={addRow} style={{ marginTop: 8 }}>
        添加模型单价
      </Button>
    </div>
  );
}

export function ConfigValueInput({ spec, value, onChange, disabled, onValidityChange }: ConfigValueInputProps) {
  switch (spec.valueType) {
    case "number":
      return (
        <UnitWrap unit={spec.unit}>
          <InputNumber
            disabled={disabled}
            style={{ width: 180 }}
            value={typeof value === "number" ? value : null}
            status={typeof value !== "number" ? "error" : undefined}
            onChange={(v) => onChange(v ?? null)}
          />
        </UnitWrap>
      );
    case "daysList":
      return <DaysListField spec={spec} value={value} onChange={onChange} disabled={disabled} onValidityChange={onValidityChange} />;
    case "boolean":
      return <Switch checked={Boolean(value)} disabled={disabled} onChange={(v) => onChange(v)} />;
    case "budgetMode":
      return (
        <Radio.Group value={String(value ?? "WARN")} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          <Radio.Button value="WARN">仅告警（推荐）</Radio.Button>
          <Radio.Button value="BLOCK">硬拦截</Radio.Button>
        </Radio.Group>
      );
    case "decimal":
      return (
        <UnitWrap unit={spec.unit}>
          <Input
            disabled={disabled}
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value.trim())}
            placeholder={spec.placeholder}
            style={{ width: 200 }}
          />
        </UnitWrap>
      );
    case "nullableDecimal":
      return (
        <UnitWrap unit={spec.unit}>
          <Input
            allowClear
            disabled={disabled}
            value={value === null || value === undefined ? "" : String(value)}
            onChange={(e) => onChange(e.target.value.trim() ? e.target.value.trim() : null)}
            placeholder="留空表示不限"
            style={{ width: 200 }}
          />
        </UnitWrap>
      );
    case "modelPrices":
      return <ModelPricesField spec={spec} value={value} onChange={onChange} disabled={disabled} />;
  }
}
