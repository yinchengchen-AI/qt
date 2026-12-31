import { afterEach, describe, expect, it, vi } from "vitest";
import { useMessageStream } from "@/lib/client/use-message-stream";
import { HookHarness } from "@/tests/helpers/hook-harness";
import { MessageStreamDeduper, parseMessageNewEvent } from "@/lib/message/stream";

describe("SSE message:new 解析与去重", () => {
  it("解析 hub 的 { payload } 包装与裸 row", () => {
    const raw = {
      id: "m-1",
      type: "CONTRACT_EXPIRING",
      title: "合同到期",
      content: "7 天后到期",
      link: { kind: "contract", id: "c-1" },
      createdAt: "2026-12-31T02:00:00.000Z",
      readAt: null,
      receiverUserId: "u-1"
    };
    expect(parseMessageNewEvent(JSON.stringify({ kind: "message:new", payload: raw }))).toEqual(raw);
    expect(parseMessageNewEvent(JSON.stringify(raw))).toEqual(raw);
    expect(parseMessageNewEvent("{broken")).toBeNull();
    expect(parseMessageNewEvent(JSON.stringify({ payload: null }))).toBeNull();
  });

  it("同一消息在 TTL 内重复推送只接收一次,过期后允许再次通过", () => {
    const deduper = new MessageStreamDeduper(1_000, 100);
    expect(deduper.accept("m-1", 10_000)).toBe(true);
    expect(deduper.accept("m-1", 10_500)).toBe(false);
    expect(deduper.accept("m-2", 10_600)).toBe(true);
    expect(deduper.accept("m-1", 11_001)).toBe(true);
  });

  it("超出容量上限时淘汰最旧记录且不影响最近记录", () => {
    const deduper = new MessageStreamDeduper(60_000, 2);
    expect(deduper.accept("m1", 1)).toBe(true);
    expect(deduper.accept("m2", 2)).toBe(true);
    expect(deduper.accept("m3", 3)).toBe(true);
    expect(deduper.accept("m3", 4)).toBe(false);
    expect(deduper.accept("m2", 5)).toBe(false);
  });
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  listeners = new Map<string, Array<(ev: { data: string }) => void>>();
  constructor(public url: string, public init?: { withCredentials?: boolean }) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: (ev: { data: string }) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify(data) });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useMessageStream 共享连接与入口去重", () => {
  it("多个组件共享一条 EventSource,同 id 重复 message:new 只派发一次,全部卸载后不再回调", async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("EventSource", FakeEventSource);
    const a = vi.fn();
    const b = vi.fn();
    const ha = new HookHarness(() => useMessageStream({ onNewMessage: a }), {});
    const hb = new HookHarness(() => useMessageStream({ onNewMessage: b }), {});
    await ha.flush();
    await hb.flush();
    expect(FakeEventSource.instances).toHaveLength(1);
    const es = FakeEventSource.instances[0]!;
    expect(es.init).toEqual({ withCredentials: true });

    const payload = {
      id: "sse-1",
      type: "PAYMENT_RECEIVED",
      title: "回款",
      createdAt: "2026-12-31T02:00:00.000Z",
      receiverUserId: "u1"
    };
    es.emit("message:new", { kind: "message:new", payload });
    es.emit("message:new", { kind: "message:new", payload });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(a.mock.calls[0]![0]).toMatchObject({ id: "sse-1", readAt: null, content: "" });

    ha.unmount();
    hb.unmount();
    es.emit("message:new", { kind: "message:new", payload: { ...payload, id: "sse-2" } });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});
