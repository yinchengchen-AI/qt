import { describe, it, expect } from "vitest";
import { consumeModalThenable } from "@/components/system/config-scope-panel";

describe("consumeModalThenable 消费 modal.confirm 派生 thenable/Promise", () => {
  it("原生 rejected Promise 的 rejection 被消费（resolves 且不触发 unhandledRejection）", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(consumeModalThenable(Promise.reject(new Error("boom")))).resolves.toBeUndefined();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("非 Promise 的 thenable（仅 .then，无 .catch）通过 .then 订阅以触发调用方订阅语义", async () => {
    let thenCalled = false;
    const thenable = {
      then(onFulfilled: (value: unknown) => unknown) {
        thenCalled = true;
        return Promise.resolve(false).then(onFulfilled);
      },
    };
    await expect(consumeModalThenable(thenable)).resolves.toBeUndefined();
    expect(thenCalled).toBe(true);
  });

  it("then 同步抛错的异常分支也被吞掉为 fulfilled", async () => {
    await expect(
      consumeModalThenable({
        then() {
          throw new Error("sync then failure");
        },
      })
    ).resolves.toBeUndefined();
  });
});
