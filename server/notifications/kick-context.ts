import { AsyncLocalStorage } from "node:async_hooks";

/** 每个外层事务作用域独立的待推送 userId 集合，避免并发事务互相 flush 未提交数据。 */
export const kickScopeStorage = new AsyncLocalStorage<Set<string>>();
