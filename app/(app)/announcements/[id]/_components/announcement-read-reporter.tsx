"use client";
// 公告已读上报: 详情页 mount 时 POST /api/announcements/[id]/read。
// 失败静默 (公告软删/过期/网络错误都不影响阅读)。
import { useEffect } from "react";

// 同一浏览器会话内已成功上报或正在上报的公告无需重复请求 (StrictMode 双 effect / 同详情往返均受益);
// 失败时移出集合, 下次进入详情可重试。
const reportedIds = new Set<string>();

export function AnnouncementReadReporter({ id }: { id: string }) {
  useEffect(() => {
    if (reportedIds.has(id)) return;
    reportedIds.add(id);
    fetch(`/api/announcements/${id}/read`, { method: "POST", credentials: "include" })
      .then((res) => {
        if (!res.ok) reportedIds.delete(id);
      })
      .catch(() => {
        reportedIds.delete(id);
      });
  }, [id]);
  return null;
}
