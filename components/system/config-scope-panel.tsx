"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, App as AntdApp, Button, Empty, Popconfirm, Space, Spin, Tag, Typography } from "antd";
import { getConfigSpec, type ConfigScope } from "@/lib/shared/system-config-schema";
import { formatConfigSummaryValue, getConfigCrossFieldError, isConfigDirty, mergeSavedConfigDraft } from "@/lib/shared/config-form";
import { formatDateTime } from "@/lib/shared/format";
import { fetchApiData } from "@/lib/client/fetch-api";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { ConfigValueInput } from "@/components/system/config-value-input";
import type { ConfigItemView } from "@/server/services/system/config";

export { isConfigDirty } from "@/lib/shared/config-form";

export type ConfigScopePanelProps = {
  scope: ConfigScope;
  groupFilter?: string[];
  readOnly?: boolean;
  onSaved?: () => void;
};

const SOURCE_TAG: Record<ConfigItemView["source"], { color: string; text: string }> = {
  db: { color: "blue", text: "数据库设置" },
  env: { color: "purple", text: "env 变量" },
  default: { color: "default", text: "系统默认" },
};

function cloneConfigValue(value: unknown): unknown {
  return value !== null && typeof value === "object" ? structuredClone(value) : value;
}

function isRetentionShortenKey(key: string): boolean {
  return key === "message.purgeDeletedAfterDays" || key === "message.archiveAfterReadDays";
}

/**
 * 消费 modal.confirm 返回实例：antd 实例只有 .then 没有 .catch，需用 Promise.resolve 同化后再接 rejection 处理。
 * 调用 .then 也会让 antd modal 进入订阅模式，避免 onOk reject 派生未处理的 Promise。
 * 返回值恒 fulfilled，调用方 void 丢弃或测试 await 均不会触发 unhandledrejection。
 */
export function consumeModalThenable(instance: unknown): Promise<void> {
  return Promise.resolve(instance).then(
    () => undefined,
    () => undefined
  );
}

export function ConfigScopePanel({ scope, groupFilter, readOnly = false, onSaved }: ConfigScopePanelProps) {
  const { message, modal } = AntdApp.useApp();
  const { isMobile } = useResponsive();
  const [items, setItems] = useState<ConfigItemView[]>([]);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [invalidKeys, setInvalidKeys] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await fetchApiData<ConfigItemView[]>(
        `/api/system/config?scope=${encodeURIComponent(scope)}`
      );
      if (seq !== requestSeqRef.current) return;
      const nextDraft: Record<string, unknown> = {};
      for (const item of list) nextDraft[item.key] = cloneConfigValue(item.currentValue);
      setItems(list);
      setDraft(nextDraft);
      setInvalidKeys({});
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      setError((e as Error).message || "加载参数失败");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    setItems([]);
    setDraft({});
    void reload();
  }, [reload]);

  // 保存/恢复后重新拉取列表，但只合并本次保存/重置的 key，保留其它草稿与请求期间的新编辑
  const refreshAfterMutation = useCallback(
    async (appliedKeys: string[], submittedValues: Record<string, unknown>) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const list = await fetchApiData<ConfigItemView[]>(
          `/api/system/config?scope=${encodeURIComponent(scope)}`
        );
        if (seq !== requestSeqRef.current) return;
        setItems(list);
        setDraft((prev) => mergeSavedConfigDraft(prev, list, appliedKeys, submittedValues));
      } catch (e) {
        if (seq !== requestSeqRef.current) return;
        message.error((e as Error).message || "刷新参数失败");
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [scope, message]
  );

  const visibleItems = useMemo(
    () => (groupFilter ? items.filter((i) => groupFilter.includes(i.group)) : items),
    [items, groupFilter]
  );

  const groups = useMemo(() => {
    const byGroup = new Map<string, ConfigItemView[]>();
    for (const item of visibleItems) {
      const arr = byGroup.get(item.group);
      if (arr) arr.push(item);
      else byGroup.set(item.group, [item]);
    }
    return Array.from(byGroup.entries()).map(([group, list]) => ({ group, items: list }));
  }, [visibleItems]);

  // 用本 scope 当前生效值 + 全部未保存草稿合并，保证跨字段规则（预算模式 × 月度预算）判断与后端一致
  const mergedScopeValues = useMemo(() => {
    const merged: Record<string, unknown> = {};
    for (const item of items) merged[item.key] = item.currentValue;
    for (const [key, value] of Object.entries(draft)) merged[key] = value;
    return merged;
  }, [items, draft]);

  const handleReset = async (key: string) => {
    const submittedValue = draft[key];
    setResettingKey(key);
    try {
      const res = await fetch("/api/system/config/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ keys: [key] }),
      });
      const j = await res.json();
      if (j.code !== 0) {
        message.error(j.message || "恢复默认失败");
        return;
      }
      message.success("已恢复默认");
      await refreshAfterMutation([key], { [key]: submittedValue });
      onSaved?.();
    } catch (e) {
      message.error((e as Error).message || "恢复默认失败");
    } finally {
      setResettingKey(null);
    }
  };

  const openSaveConfirm = (dirtyItems: ConfigItemView[]) => {
    const values: Record<string, unknown> = {};
    for (const item of dirtyItems) values[item.key] = draft[item.key];

    const instance = modal.confirm({
      title: "确认保存参数修改",
      width: 560,
      content: (
        <div style={{ maxHeight: 360, overflowY: "auto" }}>
          {dirtyItems.map((item) => {
            const nextVal = values[item.key];
            const showShortenWarn =
              isRetentionShortenKey(item.key) &&
              typeof item.currentValue === "number" &&
              typeof nextVal === "number" &&
              nextVal < item.currentValue;
            return (
              <div key={item.key} style={{ marginBottom: 10 }}>
                <div style={{ wordBreak: "break-word" }}>
                  <span style={{ fontWeight: 600 }}>{item.label}</span>
                  {`: ${formatConfigSummaryValue(item.currentValue, item.valueType)} → ${formatConfigSummaryValue(nextVal, item.valueType)}`}
                </div>
                {showShortenWarn ? (
                  <div style={{ color: "#d46b08" }}>注意：缩短保留天数后，下次定时任务将按新标准处理更多数据。</div>
                ) : null}
              </div>
            );
          })}
        </div>
      ),
      okText: "保存生效",
      cancelText: "取消",
      onOk: async () => {
        try {
          const res = await fetch("/api/system/config", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ values }),
          });
          const j = await res.json();
          if (j.code !== 0) throw new Error(j.message || "保存失败");
          message.success("参数已保存并即时生效");
          await refreshAfterMutation(Object.keys(values), values);
          onSaved?.();
        } catch (e) {
          message.error((e as Error).message || "保存失败");
          throw e;
        }
      },
    });
    void consumeModalThenable(instance);
  };

  return (
    <div>
      {error ? (
        <Alert
          style={{ marginBottom: 16 }}
          type="error"
          showIcon
          message="参数加载失败"
          description={error}
          action={<Button size="small" onClick={() => void reload()}>重试</Button>}
        />
      ) : null}
      <Spin spinning={loading}>
        {groups.length === 0 && !loading ? (
          <Empty description={error ? "参数加载失败" : "暂无可显示的参数"} />
        ) : (
          groups.map(({ group, items: groupItems }) => {
            const dirtyItems = groupItems.filter(
              (item) => item.key in draft && isConfigDirty(item.currentValue, draft[item.key])
            );
            const hasDaysListInvalid = groupItems.some((it) => Boolean(invalidKeys[it.key]));
            const hasValueSchemaInvalid = groupItems.some((it) => {
              if (it.valueType === "daysList") return false;
              const spec = getConfigSpec(it.key);
              if (!spec) return true;
              const val = it.key in draft ? draft[it.key] : it.currentValue;
              return !spec.schema.safeParse(val).success;
            });
            const touchesBudgetRule = groupItems.some(
              (it) => it.key === "ai.budgetMode" || it.key === "ai.monthlyBudgetUsd"
            );
            const crossFieldError = touchesBudgetRule ? getConfigCrossFieldError(mergedScopeValues) : null;
            const groupHasInvalid = hasDaysListInvalid || hasValueSchemaInvalid || Boolean(crossFieldError);
            return (
              <div key={group} style={{ marginBottom: 24 }}>
                <Typography.Title level={5} style={{ marginTop: 0 }}>
                  {group}
                </Typography.Title>
                <div>
                  {groupItems.map((item) => {
                    const spec = getConfigSpec(item.key);
                    if (!spec) return null;
                    const tag = SOURCE_TAG[item.source] ?? SOURCE_TAG.default;
                    return (
                      <div
                        key={item.key}
                        style={{
                          display: "flex",
                          flexDirection: isMobile ? "column" : "row",
                          alignItems: isMobile ? "flex-start" : "center",
                          justifyContent: "space-between",
                          flexWrap: "wrap",
                          gap: 12,
                          padding: "12px 0",
                          borderBottom: "1px solid #f0f0f0",
                        }}
                      >
                        <div style={{ flex: isMobile ? "1 1 100%" : "1 1 240px", minWidth: 220 }}>
                          <div style={{ fontWeight: 600 }}>{item.label}</div>
                          <div style={{ fontSize: 12, color: "rgba(0, 0, 0, 0.45)", marginTop: 4 }}>
                            {item.description}
                          </div>
                        </div>
                        <Space size={12} wrap align="center" style={{ flex: isMobile ? "1 1 100%" : undefined }}>
                          <ConfigValueInput
                            spec={spec}
                            value={item.key in draft ? draft[item.key] : item.currentValue}
                            onChange={(next) => setDraft((prev) => ({ ...prev, [item.key]: next }))}
                            onValidityChange={(ok) => setInvalidKeys((prev) => {
                              const bad = !ok;
                              if (Boolean(prev[item.key]) === bad) return prev;
                              return { ...prev, [item.key]: bad };
                            })}
                            disabled={readOnly}
                          />
                          <Tag color={tag.color}>{tag.text}</Tag>
                          {item.source === "db" ? (
                            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                              {formatDateTime(item.updatedAt)}
                            </Typography.Text>
                          ) : null}
                          {item.source === "db" && !readOnly ? (
                            <Popconfirm
                              title="恢复默认"
                              description="恢复后将删除数据库覆盖值，回退到环境变量或系统默认。"
                              okText="确定"
                              cancelText="取消"
                              onConfirm={() => handleReset(item.key)}
                            >
                              <Button type="link" size="small" loading={resettingKey === item.key}>
                                恢复默认
                              </Button>
                            </Popconfirm>
                          ) : null}
                        </Space>
                      </div>
                    );
                  })}
                </div>
                {!readOnly ? (
                  <div style={{ marginTop: 12, display: "flex", justifyContent: "flex-end" }}>
                    <Space size={12}>
                      {dirtyItems.length > 0 ? (
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          本组有 {dirtyItems.length} 项未保存修改
                        </Typography.Text>
                      ) : null}
                      {hasDaysListInvalid ? (
                        <Typography.Text type="danger" style={{ fontSize: 12 }}>
                          本组存在非法档位输入，请修正后再保存（当前非法输入未提交）
                        </Typography.Text>
                      ) : null}
                      {hasValueSchemaInvalid ? (
                        <Typography.Text type="danger" style={{ fontSize: 12 }}>
                          本组存在未填写或超出范围的数值，请修正后再保存
                        </Typography.Text>
                      ) : null}
                      {crossFieldError ? (
                        <Typography.Text type="danger" style={{ fontSize: 12 }}>
                          {crossFieldError}
                        </Typography.Text>
                      ) : null}
                      <Button
                        type="primary"
                        disabled={dirtyItems.length === 0 || groupHasInvalid}
                        onClick={() => openSaveConfirm(dirtyItems)}
                      >
                        保存本组修改
                      </Button>
                    </Space>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </Spin>
    </div>
  );
}
