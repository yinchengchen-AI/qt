import { kickScopeStorage } from "./kick-context";

async function flushKickSet(users: Set<string>): Promise<void> {
  if (users.size === 0) return;
  const { broadcastKick } = await import("./hub");
  for (const uid of users) broadcastKick(uid);
  users.clear();
}

/**
 * 包裹外层 prisma.$transaction 调用：
 *   - 事务内的 queueKickKick 写入本作用域独立的 Set；
 *   - 仅当事务 Promise 成功 resolve（已 COMMIT）后推送 kick；
 *   - 事务 reject/回滚时清空本作用域，绝不向外发送幽灵通知，也不污染其他并发事务。
 */
export function runWithKickScope<T>(work: () => Promise<T>): Promise<T> {
  const store = new Set<string>();
  return kickScopeStorage.run(store, work).then(
    async (value) => {
      await flushKickSet(store);
      return value;
    },
    (err: unknown) => {
      store.clear();
      throw err;
    },
  );
}
