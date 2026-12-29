import React, { type ReactElement } from "react";

type Slot =
  | { kind: "state"; value: unknown }
  | { kind: "ref"; ref: { current: unknown } }
  | { kind: "memo"; deps: readonly unknown[] | undefined; value: unknown }
  | { kind: "effect"; deps: readonly unknown[] | undefined; cleanup: (() => void) | undefined };

type ReactSharedInternals = { H: unknown };

function getReactSharedInternals(): ReactSharedInternals {
  const internals = (React as unknown as Record<string, unknown>)
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  if (!internals || typeof internals !== "object") {
    throw new Error("React shared internals unavailable");
  }
  return internals as ReactSharedInternals;
}

function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  return next.some((dep, i) => !Object.is(dep, prev[i]));
}

/**
 * 无 DOM 环境下的真实 React hooks 驱动器：
 * 直接调用被测函数组件，向 React dispatcher 提供真实的 useState/useRef/useMemo/useCallback/useEffect/useContext，
 * 因此组件内的状态更新、effect 副作用、异步 fetch 与事件回调都会真实执行（非 SSR 静态字符串断言）。
 * 注意：仅执行被测组件自身的函数体，返回 JSX 中的子组件（antd 组件等）保持为元素节点供断言 props / 手动触发事件。
 */
export class HookHarness<TProps> {
  private hooks: Slot[] = [];
  private hookIndex = 0;
  private pendingEffects: Array<() => void> = [];
  private props: TProps;
  private dirty = true;
  private mounted = true;
  private readonly contexts: Map<unknown, unknown>;
  private readonly component: (props: TProps) => unknown;
  private readonly internals = getReactSharedInternals();
  private treeValue: unknown;
  private readonly dispatcher: Record<string, unknown>;

  constructor(
    component: (props: TProps) => unknown,
    initialProps: TProps,
    options?: { contexts?: Map<unknown, unknown> }
  ) {
    this.component = component;
    this.props = initialProps;
    this.contexts = options?.contexts ?? new Map();

    const memoHook = (factory: () => unknown, deps?: readonly unknown[]): unknown => {
      const idx = this.hookIndex++;
      const prev = this.hooks[idx];
      if (prev && prev.kind === "memo" && !depsChanged(prev.deps, deps)) return prev.value;
      const value = factory();
      this.hooks[idx] = { kind: "memo", deps, value };
      return value;
    };
    const effectHook = (create: () => void | (() => void), deps?: readonly unknown[]): void => {
      const idx = this.hookIndex++;
      let slot = this.hooks[idx];
      if (!slot) {
        slot = { kind: "effect", deps: undefined, cleanup: undefined };
        this.hooks[idx] = slot;
      }
      if (slot.kind !== "effect") throw new Error("hook slot kind mismatch at effect");
      const effectSlot = slot;
      if (depsChanged(effectSlot.deps, deps)) {
        effectSlot.deps = deps;
        this.pendingEffects.push(() => {
          if (!this.mounted) return;
          effectSlot.cleanup?.();
          const cleanup = create();
          effectSlot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        });
      }
    };

    this.dispatcher = {
      useState: <T,>(initial: T | (() => T)): readonly [T, (action: T | ((prev: T) => T)) => void] => {
        const idx = this.hookIndex++;
        let slot = this.hooks[idx];
        if (!slot) {
          slot = { kind: "state", value: typeof initial === "function" ? (initial as () => T)() : initial };
          this.hooks[idx] = slot;
        }
        if (slot.kind !== "state") throw new Error("hook slot kind mismatch at state");
        const stateSlot = slot;
        const setState = (action: T | ((prev: T) => T)) => {
          const prev = stateSlot.value as T;
          const next = typeof action === "function" ? (action as (prev: T) => T)(prev) : action;
          if (!Object.is(next, prev)) {
            stateSlot.value = next;
            this.dirty = true;
          }
        };
        return [stateSlot.value as T, setState] as const;
      },
      useRef: <T,>(initial: T): { current: T } => {
        const idx = this.hookIndex++;
        let slot = this.hooks[idx];
        if (!slot) {
          slot = { kind: "ref", ref: { current: initial } };
          this.hooks[idx] = slot;
        }
        if (slot.kind !== "ref") throw new Error("hook slot kind mismatch at ref");
        return slot.ref as { current: T };
      },
      useMemo: (factory: () => unknown, deps?: readonly unknown[]) => memoHook(factory, deps),
      useCallback: (fn: unknown, deps?: readonly unknown[]) => memoHook(() => fn, deps),
      useEffect: effectHook,
      useLayoutEffect: effectHook,
      useContext: (ctx: unknown) => {
        if (this.contexts.has(ctx)) return this.contexts.get(ctx);
        const current = (ctx as { _currentValue?: unknown })._currentValue;
        // 兼容 antd ESM/CJS 双实例下的 AppContext：按默认上下文形状匹配注入值
        if (this.contexts.has("app-context")) {
          const curObj = current as Record<string, unknown> | undefined;
          if (curObj && "message" in curObj && "modal" in curObj && "notification" in curObj) {
            return this.contexts.get("app-context");
          }
        }
        return current;
      },
      useDebugValue: () => {},
    };
  }

  get tree(): unknown {
    return this.treeValue;
  }

  private renderOnce(): void {
    if (!this.mounted) return;
    this.dirty = false;
    this.hookIndex = 0;
    const prevH = this.internals.H;
    this.internals.H = this.dispatcher;
    try {
      this.treeValue = this.component(this.props);
    } finally {
      this.internals.H = prevH;
    }
    const effects = this.pendingEffects.splice(0);
    for (const run of effects) run();
  }

  async flush(): Promise<void> {
    for (let round = 0; round < 100; round++) {
      if (this.dirty || this.pendingEffects.length > 0) this.renderOnce();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!this.dirty && this.pendingEffects.length === 0) return;
    }
    throw new Error("HookHarness.flush did not settle within 100 rounds");
  }

  async updateProps(next: TProps): Promise<void> {
    this.props = next;
    this.dirty = true;
    await this.flush();
  }

  unmount(): void {
    this.mounted = false;
    for (const slot of this.hooks) {
      if (slot.kind === "effect") slot.cleanup?.();
    }
    this.pendingEffects = [];
  }
}

type ElementLike = ReactElement<Record<string, unknown>>;

/** 遍历已返回的 JSX 元素树（不执行子组件函数体），深度优先返回匹配元素。 */
export function findElements(
  node: unknown,
  predicate: (el: ElementLike) => boolean
): ElementLike[] {
  const out: ElementLike[] = [];
  const visit = (cur: unknown) => {
    if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
      return;
    }
    if (!React.isValidElement(cur)) return;
    const el = cur as ElementLike;
    if (predicate(el)) out.push(el);
    visit(el.props.children);
  };
  visit(node);
  return out;
}

/** 按 React 函数组件引用或原生标签名匹配元素。 */
export function findByType(node: unknown, type: unknown): ElementLike[] {
  return findElements(node, (el) => el.type === type);
}

export function findButtonByText(node: unknown, text: string): ElementLike[] {
  return findElements(node, (el) => el.props.children === text);
}
