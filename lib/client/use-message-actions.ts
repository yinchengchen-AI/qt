"use client";

import { useCallback, useState } from "react";
import { App as AntdApp } from "antd";
import { markAllMessagesReadApi, markMessageReadApi } from "@/lib/client/message-api";
import { emitMessageCache } from "@/lib/message/cache";
import { adjustUnreadCount, refreshUnread, setUnreadCount } from "@/lib/message/unread";
import { useT } from "@/lib/shared/i18n";
import type { MessageRowPayload } from "@/lib/message/types";

// 跨页面与抽屉共享进行中的请求, 防止同一消息在多处并发点击导致重复 PATCH / 重复扣未读数。
const sharedReads = new Map<string, Promise<boolean>>();
let sharedMarkAll: Promise<boolean> | null = null;

export function useMessageActions() {
  const { message } = AntdApp.useApp();
  const t = useT();
  const [markingIds, setMarkingIds] = useState<string[]>([]);
  const [markingAll, setMarkingAll] = useState(false);

  const track = useCallback((id: string) => {
    setMarkingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);
  const untrack = useCallback((id: string) => {
    setMarkingIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : prev));
  }, []);

  const markRead = useCallback(
    (row: MessageRowPayload, options: { silent?: boolean } = {}): Promise<boolean> => {
      if (row.readAt) return Promise.resolve(true);
      const existing = sharedReads.get(row.id);
      if (existing) {
        track(row.id);
        return existing.finally(() => untrack(row.id));
      }

      // 先乐观更新本地列表与红点, 网络请求不阻塞用户跳转。
      const optimisticReadAt = new Date().toISOString();
      adjustUnreadCount(-1);
      emitMessageCache({ type: "read", id: row.id, readAt: optimisticReadAt });
      track(row.id);

      const run = async (): Promise<boolean> => {
        try {
          const result = await markMessageReadApi(row.id);
          emitMessageCache({
            type: "read",
            id: row.id,
            readAt: result.readAt ?? optimisticReadAt
          });
          void refreshUnread();
          if (!options.silent) message.success(t("messages.toast.markRead"));
          return true;
        } catch (error) {
          void refreshUnread();
          emitMessageCache({ type: "revalidate" });
          // silent 只抑制成功 toast; 乐观已读失败仍需告知用户并触发服务端对账。
          const reason = error instanceof Error && error.message ? error.message : "";
          message.error(reason || t("messages.toast.actionFailed"));
          return false;
        }
      };

      const task = run().finally(() => {
        if (sharedReads.get(row.id) === task) sharedReads.delete(row.id);
      });
      sharedReads.set(row.id, task);
      return task.finally(() => untrack(row.id));
    },
    [message, t, track, untrack]
  );

  const markAll = useCallback((): Promise<boolean> => {
    if (sharedMarkAll) {
      setMarkingAll(true);
      return sharedMarkAll.finally(() => setMarkingAll(false));
    }

    const readAt = new Date().toISOString();
    setMarkingAll(true);
    setUnreadCount(0);
    emitMessageCache({ type: "readAll", readAt });

    const run = async (): Promise<boolean> => {
      try {
        const result = await markAllMessagesReadApi();
        setUnreadCount(0);
        void refreshUnread();
        // read 页签下需要拉回刚转为已读的行, all/unread 页签对账精确总数。
        emitMessageCache({ type: "revalidate" });
        message.success(t("messages.toast.markedRead", { n: result.updated }));
        return true;
      } catch (error) {
        void refreshUnread();
        emitMessageCache({ type: "revalidate" });
        const reason = error instanceof Error && error.message ? error.message : "";
        message.error(reason || t("messages.toast.actionFailed"));
        return false;
      }
    };

    const task = run().finally(() => {
      if (sharedMarkAll === task) sharedMarkAll = null;
    });
    sharedMarkAll = task;
    return task.finally(() => {
      setMarkingAll(false);
    });
  }, [message, t]);

  return {
    markRead,
    markAll,
    isMarking: useCallback((id: string) => markingIds.includes(id), [markingIds]),
    markingAll
  };
}
