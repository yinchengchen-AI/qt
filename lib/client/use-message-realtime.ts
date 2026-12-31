"use client";

import { useEffect, useRef } from "react";
import { useMessageStream } from "@/lib/client/use-message-stream";
import { emitMessageCache } from "@/lib/message/cache";
import { adjustUnreadCount, refreshUnread } from "@/lib/message/unread";

/**
 * 全局唯一的消息实时协调器 (由 DashboardShell 挂载一次):
 * 页面和抽屉都通过 SWR + message cache 事件订阅结果, 不再各自建立监听重复拉取。
 */
export function useMessageRealtime(): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useMessageStream({
    onKick: () => {
      void refreshUnread();
      if (typeof document === "undefined" || document.visibilityState !== "hidden") {
        // 事务内 emit 只发 kick; 列表 hook 内由 SWR dedupingInterval 合并高频 kick。
        emitMessageCache({ type: "revalidate" });
      }
    },
    onNewMessage: (row) => {
      if (!row.readAt) adjustUnreadCount(1);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        // 合并一批实时事件后做一次精确未读数与列表对账, 避免并发响应乱序覆盖乐观值。
        void refreshUnread();
        emitMessageCache({ type: "revalidate" });
      }, 250);
    }
  });

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);
}
