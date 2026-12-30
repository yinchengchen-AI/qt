import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Input, Popconfirm } from "antd";
import { getConfigSpec } from "@/lib/shared/system-config-schema";
import { ConfigScopePanel, type ConfigScopePanelProps } from "@/components/system/config-scope-panel";
import { ConfigValueInput } from "@/components/system/config-value-input";
import type { ConfigItemView } from "@/server/services/system/config";
import { HookHarness, findByType, findButtonByText, findElements } from "@/tests/helpers/hook-harness";

vi.mock("@/lib/client/use-breakpoint", () => ({
  useResponsive: () => ({ isMobile: false, bp: null, md: true, sm: true, lg: true, isPhone: false }),
}));

type ConfirmConfig = { title?: string; onOk?: () => Promise<unknown> | unknown };

function makeItem(
  key: string,
  currentValue: unknown,
  overrides: Partial<ConfigItemView> = {}
): ConfigItemView {
  const spec = getConfigSpec(key);
  if (!spec) throw new Error(`spec missing for ${key}`);
  return {
    key: spec.key,
    scope: spec.scope,
    group: spec.group,
    label: spec.label,
    description: spec.description,
    valueType: spec.valueType,
    ...(spec.unit !== undefined ? { unit: spec.unit } : {}),
    currentValue,
    defaultValue: spec.defaultValue,
    source: "default",
    updatedAt: null,
    updatedByName: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("ConfigScopePanel 真实状态与请求行为（hook 驱动，非 SSR 静态断言）", () => {
  let currentItems: ConfigItemView[];
  let events: string[];
  let putBodies: Array<{ values: Record<string, unknown> }>;
  let resetBodies: Array<{ keys: string[] }>;
  let putImpl: ((body: { values: Record<string, unknown> }) => Promise<unknown>) | undefined;
  let postImpl: ((body: { keys: string[] }) => Promise<unknown>) | undefined;
  let confirmConfigs: ConfirmConfig[];
  let modalThenSubscribed: number;

  const messageMock = { success: vi.fn(), error: vi.fn() };
  const modalConfirmMock = vi.fn();
  const onSavedMock = vi.fn(() => {
    events.push("onSaved");
  });

  function applyValues(values: Record<string, unknown>) {
    for (const [k, v] of Object.entries(values)) {
      currentItems = currentItems.map((item) =>
        item.key === k
          ? { ...item, currentValue: v, source: "db", updatedAt: "2026-12-29T02:00:00.000Z" }
          : item
      );
    }
  }

  function resetOne(key: string) {
    currentItems = currentItems.map((item) =>
      item.key === key
        ? { ...item, currentValue: item.defaultValue, source: "default", updatedAt: null }
        : item
    );
  }

  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const bodyText = init?.body ? String(init.body) : "";
    let payload: unknown;
    if (method === "GET") {
      events.push("GET:start");
      payload = { code: 0, data: structuredClone(currentItems) };
      events.push("GET:done");
    } else if (method === "PUT") {
      const body = JSON.parse(bodyText) as { values: Record<string, unknown> };
      putBodies.push(body);
      payload = putImpl
        ? await putImpl(body)
        : (() => {
            applyValues(body.values);
            return { code: 0, data: { updatedKeys: Object.keys(body.values) } };
          })();
    } else if (method === "POST") {
      const body = JSON.parse(bodyText) as { keys: string[] };
      resetBodies.push(body);
      payload = postImpl
        ? await postImpl(body)
        : (() => {
            for (const key of body.keys) resetOne(key);
            return { code: 0, data: { resetKeys: body.keys } };
          })();
    } else {
      payload = { code: 405, message: "method not allowed" };
    }
    return { ok: true, status: 200, json: async () => payload } as unknown as Response;
  });

  function mountPanel(props: Partial<ConfigScopePanelProps> = {}) {
    const contexts = new Map<unknown, unknown>([
      ["app-context", { message: messageMock, modal: { confirm: modalConfirmMock }, notification: {} }],
    ]);
    const fullProps: ConfigScopePanelProps = { scope: "system", onSaved: onSavedMock, ...props };
    return new HookHarness<ConfigScopePanelProps>((p) => ConfigScopePanel(p), fullProps, { contexts });
  }

  function inputProps(harness: HookHarness<ConfigScopePanelProps>, key: string) {
    const matches = findByType(harness.tree, ConfigValueInput).filter((el) => {
      const spec = (el.props as { spec?: { key?: string } }).spec;
      return spec?.key === key;
    });
    expect(matches).toHaveLength(1);
    return matches[0]!.props as { value: unknown; onChange: (next: unknown) => void };
  }

  function groupSaveButtons(harness: HookHarness<ConfigScopePanelProps>) {
    const buttons = findButtonByText(harness.tree, "保存本组修改");
    return buttons.map((b) => b.props as { disabled?: boolean; onClick: () => void });
  }

  beforeEach(() => {
    currentItems = [];
    events = [];
    putBodies = [];
    resetBodies = [];
    putImpl = undefined;
    postImpl = undefined;
    confirmConfigs = [];
    modalThenSubscribed = 0;
    vi.clearAllMocks();
    modalConfirmMock.mockImplementation((cfg: ConfirmConfig) => {
      confirmConfigs.push(cfg);
      return {
        then: (onFulfilled: (v: unknown) => void) => {
          modalThenSubscribed += 1;
          return Promise.resolve(true).then(onFulfilled);
        },
        destroy: () => {},
        update: () => {},
      };
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("daysList 非法或空输入禁用本组保存且不写 draft，恢复合法后重新允许保存", async () => {
    currentItems = [
      makeItem("contract.expireRemindDays", [30, 7, 1]),
      makeItem("invoice.overdueRemindDays", 30),
    ];
    const harness = mountPanel();
    const childHarnesses: {
      value: HookHarness<Record<string, unknown>> | null;
      field: HookHarness<Record<string, unknown>> | null;
    } = { value: null, field: null };

    const syncDays = async () => {
      for (let round = 0; round < 4; round++) {
        await harness.flush();
        const matches = findByType(harness.tree, ConfigValueInput).filter(
          (el) => (el.props as { spec?: { key?: string } }).spec?.key === "contract.expireRemindDays",
        );
        expect(matches).toHaveLength(1);
        const nextProps = matches[0]!.props as Record<string, unknown>;
        if (!childHarnesses.value) {
          childHarnesses.value = new HookHarness<Record<string, unknown>>(
            (p) => ConfigValueInput(p as unknown as Parameters<typeof ConfigValueInput>[0]),
            nextProps,
          );
        } else {
          await childHarnesses.value.updateProps(nextProps);
        }
        await childHarnesses.value.flush();

        const fieldEl = childHarnesses.value.tree as {
          type: (p: Record<string, unknown>) => unknown;
          props: Record<string, unknown>;
        } | null;
        expect(fieldEl && typeof fieldEl.type === "function").toBe(true);
        if (!childHarnesses.field) {
          childHarnesses.field = new HookHarness<Record<string, unknown>>(fieldEl!.type, fieldEl!.props);
        } else {
          await childHarnesses.field.updateProps(fieldEl!.props);
        }
        await childHarnesses.field.flush();
      }
    };

    const getDaysInput = () => {
      const inputs = findByType(childHarnesses.field!.tree, Input);
      expect(inputs).toHaveLength(1);
      return inputs[0]!.props as unknown as {
        value: string;
        status?: string;
        onChange: (e: { target: { value: string } }) => void;
        onBlur: () => void;
      };
    };
    const saveButton = () => {
      const buttons = groupSaveButtons(harness);
      expect(buttons).toHaveLength(1);
      return buttons[0]!;
    };
    const invalidHint = "请输入 1～5 个逗号分隔的 1～365 整数（不可为空）";
    const groupWarning = "本组存在非法档位输入，请修正后再保存（当前非法输入未提交）";

    try {
      await harness.flush();
      await syncDays();
      expect(getDaysInput().value).toBe("30, 7, 1");
      expect(saveButton().disabled).toBe(true);

      inputProps(harness, "invoice.overdueRemindDays").onChange(45);
      await syncDays();
      expect(inputProps(harness, "invoice.overdueRemindDays").value).toBe(45);
      expect(saveButton().disabled).toBe(false);

      getDaysInput().onChange({ target: { value: "abc" } });
      await syncDays();
      expect(getDaysInput().status).toBe("error");
      expect(getDaysInput().value).toBe("abc");
      expect(findElements(childHarnesses.field!.tree, (el) => el.props.children === invalidHint)).toHaveLength(1);
      expect(findElements(harness.tree, (el) => el.props.children === groupWarning)).toHaveLength(1);
      expect(saveButton().disabled).toBe(true);

      getDaysInput().onChange({ target: { value: "" } });
      await syncDays();
      getDaysInput().onBlur();
      await syncDays();
      expect(inputProps(harness, "contract.expireRemindDays").value).toEqual([30, 7, 1]);
      expect(getDaysInput().value).toBe("");
      expect(findElements(harness.tree, (el) => el.props.children === groupWarning)).toHaveLength(1);
      expect(saveButton().disabled).toBe(true);

      getDaysInput().onChange({ target: { value: "15, 5" } });
      await syncDays();
      getDaysInput().onBlur();
      await syncDays();
      expect(inputProps(harness, "contract.expireRemindDays").value).toEqual([15, 5]);
      expect(getDaysInput().value).toBe("15, 5");
      expect(getDaysInput().status).toBeUndefined();
      expect(findElements(childHarnesses.field!.tree, (el) => el.props.children === invalidHint)).toHaveLength(0);
      expect(findElements(childHarnesses.field!.tree, (el) => el.props.children === "逗号分隔 1～365 整数，最多 5 个档位")).toHaveLength(1);
      expect(findElements(harness.tree, (el) => el.props.children === groupWarning)).toHaveLength(0);
      expect(saveButton().disabled).toBe(false);
    } finally {
      childHarnesses.field?.unmount();
      childHarnesses.value?.unmount();
      harness.unmount();
    }
  });

  it("A 组保存只提交 A 组 dirty keys，刷新后 B 组未保存草稿与 dirty 状态保留，onSaved 在刷新后调用", async () => {
    currentItems = [
      makeItem("invoice.overdueRemindDays", 30),
      makeItem("message.archiveAfterReadDays", 90),
    ];
    const harness = mountPanel();
    await harness.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    inputProps(harness, "invoice.overdueRemindDays").onChange(45);
    inputProps(harness, "message.archiveAfterReadDays").onChange(120);
    await harness.flush();

    let buttons = groupSaveButtons(harness);
    expect(buttons.map((b) => b.disabled)).toEqual([false, false]);

    buttons[0]!.onClick();
    expect(confirmConfigs).toHaveLength(1);
    await expect(Promise.resolve(confirmConfigs[0]!.onOk?.())).resolves.toBeUndefined();
    await harness.flush();

    // 组件必须通过 thenable 的 .then 完成订阅（antd 借此进入 silent 模式，不派生 rejection）
    expect(modalThenSubscribed).toBe(1);
    expect(putBodies).toEqual([{ values: { "invoice.overdueRemindDays": 45 } }]);
    expect(events.filter((e) => e === "GET:done")).toHaveLength(2);
    expect(events.indexOf("onSaved")).toBeGreaterThan(events.lastIndexOf("GET:done"));

    expect(inputProps(harness, "invoice.overdueRemindDays").value).toBe(45);
    expect(inputProps(harness, "message.archiveAfterReadDays").value).toBe(120);
    buttons = groupSaveButtons(harness);
    expect(buttons.map((b) => b.disabled)).toEqual([true, false]);
    harness.unmount();
  });

  it("保存请求在途期间用户继续编辑的草稿不被响应后刷新覆盖（函数式 prev 合并）", async () => {
    currentItems = [
      makeItem("invoice.overdueRemindDays", 30),
      makeItem("message.archiveAfterReadDays", 90),
    ];
    const gate = deferred<unknown>();
    putImpl = async (body) => {
      await gate.promise;
      applyValues(body.values);
      return { code: 0, data: { updatedKeys: Object.keys(body.values) } };
    };
    const harness = mountPanel();
    await harness.flush();

    inputProps(harness, "invoice.overdueRemindDays").onChange(45);
    await harness.flush();
    groupSaveButtons(harness)[0]!.onClick();
    const okPromise = Promise.resolve(confirmConfigs[0]!.onOk?.());
    inputProps(harness, "message.archiveAfterReadDays").onChange(120);
    inputProps(harness, "invoice.overdueRemindDays").onChange(50);
    await harness.flush();

    gate.resolve({ code: 0 });
    await expect(okPromise).resolves.toBeUndefined();
    await harness.flush();

    expect(inputProps(harness, "message.archiveAfterReadDays").value).toBe(120);
    expect(inputProps(harness, "invoice.overdueRemindDays").value).toBe(50);
    expect(groupSaveButtons(harness).map((b) => b.disabled)).toEqual([false, false]);
    expect(onSavedMock).toHaveBeenCalledTimes(1);
    harness.unmount();
  });

  it("恢复默认仅合并被重置 key，保留其它草稿与 POST 在途编辑并在刷新后调用 onSaved", async () => {
    currentItems = [
      makeItem("invoice.overdueRemindDays", 30),
      makeItem("message.purgeDeletedAfterDays", 60, {
        source: "db",
        updatedAt: "2026-12-28T00:00:00.000Z",
      }),
    ];
    const gate = deferred<unknown>();
    postImpl = async (body) => {
      await gate.promise;
      for (const k of body.keys) resetOne(k);
      return { code: 0, data: { resetKeys: body.keys } };
    };
    const harness = mountPanel();
    await harness.flush();

    inputProps(harness, "invoice.overdueRemindDays").onChange(45);
    await harness.flush();

    const popconfirms = findByType(harness.tree, Popconfirm);
    expect(popconfirms).toHaveLength(1);
    const resetPromise = Promise.resolve(
      (popconfirms[0]!.props as { onConfirm: () => unknown }).onConfirm()
    );

    inputProps(harness, "invoice.overdueRemindDays").onChange(55);
    await harness.flush();
    gate.resolve({ code: 0 });
    await expect(resetPromise).resolves.toBeUndefined();
    await harness.flush();

    expect(resetBodies).toEqual([{ keys: ["message.purgeDeletedAfterDays"] }]);
    expect(inputProps(harness, "message.purgeDeletedAfterDays").value).toBe(30);
    expect(inputProps(harness, "invoice.overdueRemindDays").value).toBe(55);
    expect(onSavedMock).toHaveBeenCalledTimes(1);
    harness.unmount();
  });

  it("modal.confirm 返回被拒绝的 Promise 时组件消费 rejection，不触发 unhandledRejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      modalConfirmMock.mockImplementationOnce(() => Promise.reject(new Error("outer confirm rejected")));
      currentItems = [makeItem("invoice.overdueRemindDays", 30)];
      const harness = mountPanel();
      await harness.flush();
      inputProps(harness, "invoice.overdueRemindDays").onChange(40);
      await harness.flush();
      groupSaveButtons(harness)[0]!.onClick();
      await harness.flush();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
      harness.unmount();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("数值清空或 0 等非法值在前端即禁用本组保存，不弹确认框也不提交", async () => {
    currentItems = [makeItem("invoice.overdueRemindDays", 30)];
    const harness = mountPanel();
    await harness.flush();
    inputProps(harness, "invoice.overdueRemindDays").onChange(0);
    await harness.flush();

    expect(inputProps(harness, "invoice.overdueRemindDays").value).toBe(0);
    expect(groupSaveButtons(harness)[0]!.disabled).toBe(true);
    expect(confirmConfigs).toHaveLength(0);

    inputProps(harness, "invoice.overdueRemindDays").onChange(null);
    await harness.flush();
    expect(inputProps(harness, "invoice.overdueRemindDays").value).toBeNull();
    expect(groupSaveButtons(harness)[0]!.disabled).toBe(true);
    expect(confirmConfigs).toHaveLength(0);
    harness.unmount();
  });

  it("开启预算硬拦截但月度预算为空时前端拦截本组保存并提示原因", async () => {
    currentItems = [
      makeItem("ai.monthlyBudgetUsd", null),
      makeItem("ai.budgetMode", "WARN"),
    ];
    const harness = mountPanel({ scope: "ai" });
    await harness.flush();

    inputProps(harness, "ai.budgetMode").onChange("BLOCK");
    await harness.flush();
    expect(groupSaveButtons(harness)[0]!.disabled).toBe(true);
    expect(confirmConfigs).toHaveLength(0);
    expect(
      findElements(harness.tree, (el) => el.props.children === "开启预算硬拦截前必须设置大于 0 的月度预算金额")
    ).toHaveLength(1);

    inputProps(harness, "ai.monthlyBudgetUsd").onChange("200");
    await harness.flush();
    expect(groupSaveButtons(harness)[0]!.disabled).toBe(false);
    harness.unmount();
  });

  it("保存失败 onOk 抛错保留弹窗、提示服务端 message、不触发 reload/onSaved 且不丢草稿", async () => {
    currentItems = [makeItem("invoice.overdueRemindDays", 30)];
    putImpl = async () => ({ code: 400, message: "参数取值不合法：服务端拒绝该值" });
    const harness = mountPanel();
    await harness.flush();
    inputProps(harness, "invoice.overdueRemindDays").onChange(45);
    await harness.flush();

    groupSaveButtons(harness)[0]!.onClick();
    await expect(Promise.resolve(confirmConfigs[0]!.onOk?.())).rejects.toThrow(
      "参数取值不合法：服务端拒绝该值"
    );
    await harness.flush();

    expect(messageMock.error).toHaveBeenCalledWith("参数取值不合法：服务端拒绝该值");
    expect(onSavedMock).not.toHaveBeenCalled();
    expect(events.filter((e) => e === "GET:done")).toHaveLength(1);
    expect(inputProps(harness, "invoice.overdueRemindDays").value).toBe(45);
    expect(groupSaveButtons(harness)[0]!.disabled).toBe(false);
    harness.unmount();
  });
});
