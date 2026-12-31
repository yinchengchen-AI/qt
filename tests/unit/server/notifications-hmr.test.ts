import { afterEach, describe, expect, it, vi } from "vitest";

function controllerCapture() {
  const texts: string[] = [];
  const controller = {
    enqueue(chunk: Uint8Array) {
      texts.push(new TextDecoder().decode(chunk));
    },
    close() {},
    error() {}
  } as unknown as ReadableStreamDefaultController<Uint8Array>;
  return { controller, texts };
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

describe("通知 hub 跨 HMR / 模块重实例化状态一致性", () => {
  it("scheduler 定时器跨 HMR 保留时,仍向热更新后订阅的连接发送 kick", async () => {
    vi.useFakeTimers();
    const g = globalThis as Record<string, unknown>;
    delete g.__qt_notif_kick_scheduler;
    delete g.__qt_notification_hub_runtime;
    vi.resetModules();
    const hub1 = await import("@/server/notifications/hub");
    const scheduler1 = await import("@/server/notifications/scheduler");
    // 热更新前遗留的僵尸订阅,留在旧模块的 Map 里
    const zombie = controllerCapture();
    const offZombie = hub1.subscribe("u-zombie", zombie.controller);
    expect(zombie.texts).toHaveLength(0);
    // 模拟 HMR: globalThis 保留, 模块作用域重新求值
    vi.resetModules();
    const hub2 = await import("@/server/notifications/hub");
    offZombie();
    const fresh = controllerCapture();
    const off = hub2.subscribe("u-fresh", fresh.controller);
    vi.advanceTimersByTime(5_000);
    expect(fresh.texts.some((t) => t.startsWith("event: kick\n"))).toBe(true);
    expect(zombie.texts).toHaveLength(0);
    off();
    scheduler1.stopKickScheduler();
    hub1._resetForTests();
    hub2._resetForTests();
    delete g.__qt_notif_kick_scheduler;
    delete g.__qt_notification_hub_runtime;
  });
});
