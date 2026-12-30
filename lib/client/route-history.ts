export type RouteNavMode = "init" | "push" | "replace" | "pop";

const MAX_STACK = 50;
let runtimeStack: string[] = [];

/** 纯函数：维护当前标签页内的应用内路由栈。 */
export function reduceRouteStack(stack: string[], mode: RouteNavMode, url: string): string[] {
  if (!url) return stack;
  if (mode === "init") return [url];
  if (mode === "push") {
    if (stack[stack.length - 1] === url) return stack;
    return [...stack, url].slice(-MAX_STACK);
  }
  if (mode === "replace") {
    if (stack.length === 0) return [url];
    return [...stack.slice(0, -1), url];
  }
  const idx = stack.lastIndexOf(url);
  if (idx >= 0) return stack.slice(0, idx + 1);
  return [url];
}

export function resetRuntimeRouteStack(url: string): void {
  runtimeStack = reduceRouteStack(runtimeStack, "init", url);
}

export function recordRuntimeRoute(mode: Exclude<RouteNavMode, "init">, url: string): void {
  runtimeStack = reduceRouteStack(runtimeStack, mode, url);
}

/** 仅当栈顶前一条确定是本标签页内访问过的应用路由时，才走 router.back()。 */
export function canGoBackInApp(): boolean {
  return runtimeStack.length > 1;
}
