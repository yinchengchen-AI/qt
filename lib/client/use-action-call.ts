"use client";
import { useCallback, useRef, useState } from "react";
import { App as AntdApp } from "antd";

export type UseActionCallOptions = {
  /** 例如 `/api/contracts/${id}`,所有 run 调用都会 POST 到 `${baseUrl}/${action}` */
  baseUrl: string;
  /** 操作成功后调用,通常是 SWR 的 mutate */
  reload?: () => unknown;
  /** 成功提示;默认 "操作成功" */
  successMessage?: string;
  /** 按动作与返回数据定制成功提示；返回 null 则不弹默认成功提示。 */
  formatSuccessMessage?: (action: string, data: unknown) => string | null;
};

export type RunResult = boolean;

/**
 * 详情页的"动作按钮"共用:POST 到 baseUrl/action,处理错误消息 + 成功提示 + 触发 reload。
 * 模态确认 (Modal.confirm) 仍在各页内实现,因为每个动作的输入字段差异较大。
 */
export function useActionCall(options: UseActionCallOptions) {
  const { message } = AntdApp.useApp();
  const inFlightRef = useRef(false);
  const [loading, setLoading] = useState(false);

  const run = useCallback(
    async (action: string, body: unknown = {}): Promise<RunResult> => {
      if (inFlightRef.current) return false;
      inFlightRef.current = true;
      setLoading(true);
      try {
        const res = await fetch(`${options.baseUrl}/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(body)
        });
        const text = await res.text();
        let j: { code?: number; message?: string; data?: unknown };
        try {
          j = JSON.parse(text) as typeof j;
        } catch {
          message.error(`请求失败（HTTP ${res.status}），服务器返回了非预期响应`);
          return false;
        }
        if (!res.ok || j.code !== 0) {
          message.error(j.message || `请求失败（HTTP ${res.status}）`);
          return false;
        }
        const custom = options.formatSuccessMessage?.(action, j.data);
        if (custom !== null) {
          message.success(custom ?? options.successMessage ?? "操作成功");
        }
        if (options.reload) await options.reload();
        return true;
      } catch (e) {
        message.error((e as Error).message);
        return false;
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [options, message]
  );

  return { run, loading };
}
