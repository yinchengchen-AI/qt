import { describe, it, expect, vi } from "vitest";
import { runCleanupSteps } from "@/tests/helpers/run-cleanup-steps";

describe("runCleanupSteps 清理故障隔离", () => {
  it("第 1 步 reject 时第 2/3 步与 disconnect 仍全部按序执行, 最终 rejects 且错误消息含第 1 步 name", async () => {
    const calls: string[] = [];
    const disconnect = vi.fn(async () => {
      calls.push("disconnect");
    });
    const promise = runCleanupSteps(
      [
        {
          name: "删除附件",
          run: async () => {
            calls.push("step1");
            throw new Error("FK 模拟失败");
          },
        },
        {
          name: "删除合同",
          run: async () => {
            calls.push("step2");
          },
        },
        {
          name: "删除自建用户",
          run: async () => {
            calls.push("step3");
          },
        },
      ],
      disconnect,
    );

    await expect(promise).rejects.toThrow(/测试清理步骤失败（1 步）：\n删除附件: FK 模拟失败/);
    expect(calls).toEqual(["step1", "step2", "step3", "disconnect"]);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("全部步骤成功时不抛错且 disconnect 最后执行", async () => {
    const calls: string[] = [];
    const disconnect = vi.fn(async () => {
      calls.push("disconnect");
    });

    await expect(
      runCleanupSteps(
        [
          { name: "s1", run: async () => { calls.push("s1"); } },
          { name: "s2", run: async () => { calls.push("s2"); } },
        ],
        disconnect,
      ),
    ).resolves.toBeUndefined();

    expect(calls).toEqual(["s1", "s2", "disconnect"]);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("测试中途清理不传 disconnect 时不调用 disconnect（成功与失败均如此）", async () => {
    const disconnectSpy = vi.fn(async () => undefined);
    const calls: string[] = [];

    await expect(
      runCleanupSteps([
        { name: "local-1", run: async () => { calls.push("local-1"); } },
        { name: "local-2", run: async () => { calls.push("local-2"); } },
      ]),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(["local-1", "local-2"]);
    expect(disconnectSpy).not.toHaveBeenCalled();

    await expect(
      runCleanupSteps([
        {
          name: "local-fail",
          run: async () => {
            calls.push("local-fail");
            throw new Error("local boom");
          },
        },
        { name: "local-after", run: async () => { calls.push("local-after"); } },
      ]),
    ).rejects.toThrow(/local-fail: local boom/);
    expect(calls).toEqual(["local-1", "local-2", "local-fail", "local-after"]);
    expect(disconnectSpy).not.toHaveBeenCalled();
  });

  it("多步失败（含非 Error 抛出）与 disconnect 失败均聚合到错误消息", async () => {
    const calls: string[] = [];
    const disconnect = vi.fn(async () => {
      calls.push("disconnect");
      throw new Error("disconnect boom");
    });

    const promise = runCleanupSteps(
      [
        {
          name: "first-fail",
          run: async () => {
            calls.push("first-fail");
            throw "string error";
          },
        },
        { name: "ok-step", run: async () => { calls.push("ok-step"); } },
        {
          name: "last-fail",
          run: async () => {
            calls.push("last-fail");
            throw new Error("second boom");
          },
        },
      ],
      disconnect,
    );

    await expect(promise).rejects.toThrow(/测试清理步骤失败（3 步）：/);
    await expect(promise).rejects.toThrow(/first-fail: string error/);
    await expect(promise).rejects.toThrow(/last-fail: second boom/);
    await expect(promise).rejects.toThrow(/disconnect: disconnect boom/);
    expect(calls).toEqual(["first-fail", "ok-step", "last-fail", "disconnect"]);
  });
});
