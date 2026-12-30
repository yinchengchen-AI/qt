export type CleanupStep = {
  name: string;
  run: () => Promise<unknown>;
};

/**
 * 按顺序执行清理步骤并隔离单步故障：任一步失败只记录原因、不中断后续步骤；
 * 若传入 disconnect 则在所有清理步骤之后独立执行（测试中途局部清理不要传）；
 * 全部尝试完毕后若有任何失败统一抛错，绝不静默吞错。
 */
export async function runCleanupSteps(
  steps: Array<CleanupStep>,
  disconnect?: () => Promise<void>,
): Promise<void> {
  const failures: string[] = [];
  for (const step of steps) {
    try {
      await step.run();
    } catch (e) {
      failures.push(`${step.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (disconnect) {
    try {
      await disconnect();
    } catch (e) {
      failures.push(`disconnect: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`测试清理步骤失败（${failures.length} 步）：\n${failures.join("\n")}`);
  }
}
