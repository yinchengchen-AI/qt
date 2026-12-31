import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithKickScope } from "@/server/notifications/kick-scope";
import { _resetForTests, queueKickKick, subscribe } from "@/server/notifications/hub";

afterEach(() => {
  _resetForTests();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("runWithKickScope 并发事务隔离与回滚安全", () => {
  it("B 提交只推 B 不提前推未提交的 A；A 回滚不推 A；A 后续提交只推一次", async () => {
    const gateA = deferred();
    const ctrlA = { enqueue: vi.fn(), close: vi.fn() };
    const ctrlB = { enqueue: vi.fn(), close: vi.fn() };
    const ctrlC = { enqueue: vi.fn(), close: vi.fn() };
    const unsubA = subscribe("u-kick-A", ctrlA as unknown as ReadableStreamDefaultController<Uint8Array>);
    const unsubB = subscribe("u-kick-B", ctrlB as unknown as ReadableStreamDefaultController<Uint8Array>);
    const unsubC = subscribe("u-kick-C", ctrlC as unknown as ReadableStreamDefaultController<Uint8Array>);

    try {
      const txA = runWithKickScope(async () => {
        queueKickKick(["u-kick-A"]);
        await gateA.promise;
      });
      const txB = runWithKickScope(async () => {
        queueKickKick(["u-kick-B"]);
      });
      await txB;
      expect(ctrlB.enqueue).toHaveBeenCalledTimes(1);
      expect(ctrlA.enqueue).not.toHaveBeenCalled();

      await expect(runWithKickScope(async () => {
        queueKickKick(["u-kick-C"]);
        throw new Error("rollback C");
      })).rejects.toThrow("rollback C");
      expect(ctrlC.enqueue).not.toHaveBeenCalled();

      gateA.resolve();
      await txA;
      expect(ctrlA.enqueue).toHaveBeenCalledTimes(1);
    } finally {
      gateA.resolve();
      unsubA();
      unsubB();
      unsubC();
    }
  });
});
