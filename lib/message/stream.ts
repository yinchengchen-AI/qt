import { normalizeMessageRow } from "@/lib/message/center";
import type { MessageRowPayload } from "@/lib/message/types";

/** 解析 SSE message:new 的 data 字段, 兼容 hub 的 { payload } 包装与直接 row。 */
export function parseMessageNewEvent(data: string): MessageRowPayload | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    return normalizeMessageRow("payload" in obj ? obj.payload : obj);
  } catch {
    return null;
  }
}

/**
 * 有界 TTL 去重器: 后端 5s 回查窗口可能把刚写过的同一条消息再次推送,
 * 客户端在入口去重, 避免列表重复插入或乐观未读数重复 +1。
 */
export class MessageStreamDeduper {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = 60_000,
    private readonly maxSize = 500
  ) {}

  accept(id: string, nowMs = Date.now()): boolean {
    for (const [key, ts] of this.seen) {
      if (nowMs - ts >= this.ttlMs) this.seen.delete(key);
    }
    if (this.seen.has(id)) return false;
    this.seen.set(id, nowMs);
    const limit = Math.max(1, this.maxSize);
    while (this.seen.size > limit) {
      const oldest = this.seen.keys().next().value;
      if (typeof oldest !== "string") break;
      this.seen.delete(oldest);
    }
    return true;
  }

  clear(): void {
    this.seen.clear();
  }
}
