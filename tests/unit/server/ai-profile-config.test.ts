import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
}));

vi.mock("@/server/services/system/config", () => ({
  ensureConfigFresh: vi.fn(async () => {}),
  getConfig: vi.fn((key: string) => cfg.values.get(key)),
}));

import { isAiOutboundEnabled } from "@/server/services/ai/profile";

beforeEach(() => {
  cfg.values.clear();
  vi.stubEnv("DEEPSEEK_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_PREFILL_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_REVIEW_ENABLED", "true");
  vi.stubEnv("DEEPSEEK_BUSINESS_REPORT_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isAiOutboundEnabled 在线开关", () => {
  it("ai.enabled=false 时任意 feature 均关闭, 即使 env DEEPSEEK_ENABLED=true", () => {
    cfg.values.set("ai.enabled", false);
    cfg.values.set("ai.prefillEnabled", true);
    cfg.values.set("ai.reviewEnabled", true);
    const features = [
      "CONTRACT_PREFILL",
      "CONTRACT_REVIEW",
      "CONTRACT_OCR",
      "CONTRACT_EXTRACT",
      "BUSINESS_REPORT",
      "CONTRACT_SEARCH",
    ];
    for (const feature of features) {
      expect(isAiOutboundEnabled(feature)).toBe(false);
    }
  });

  it("prefill=false 且 review=true 时预填关、研判开、OCR/抽取保持 OR 开启", () => {
    cfg.values.set("ai.enabled", true);
    cfg.values.set("ai.prefillEnabled", false);
    cfg.values.set("ai.reviewEnabled", true);
    expect(isAiOutboundEnabled("CONTRACT_PREFILL")).toBe(false);
    expect(isAiOutboundEnabled("CONTRACT_REVIEW")).toBe(true);
    expect(isAiOutboundEnabled("CONTRACT_OCR")).toBe(true);
    expect(isAiOutboundEnabled("CONTRACT_EXTRACT")).toBe(true);
  });

  it("prefill=true 且 review=false 时预填独立开启、研判单独关闭", () => {
    cfg.values.set("ai.enabled", true);
    cfg.values.set("ai.prefillEnabled", true);
    cfg.values.set("ai.reviewEnabled", false);
    expect(isAiOutboundEnabled("CONTRACT_PREFILL")).toBe(true);
    expect(isAiOutboundEnabled("CONTRACT_REVIEW")).toBe(false);
    expect(isAiOutboundEnabled("CONTRACT_OCR")).toBe(true);
    expect(isAiOutboundEnabled("CONTRACT_EXTRACT")).toBe(true);
  });

  it("prefill 与 review 都关闭时 OCR/抽取因 OR 无可用场景而关闭", () => {
    cfg.values.set("ai.enabled", true);
    cfg.values.set("ai.prefillEnabled", false);
    cfg.values.set("ai.reviewEnabled", false);
    expect(isAiOutboundEnabled("CONTRACT_OCR")).toBe(false);
    expect(isAiOutboundEnabled("CONTRACT_EXTRACT")).toBe(false);
    expect(isAiOutboundEnabled("CONTRACT_PREFILL")).toBe(false);
    expect(isAiOutboundEnabled("CONTRACT_REVIEW")).toBe(false);
  });

  it("全局开启时 BUSINESS_REPORT 仍读自身 env, 其它 feature 默认放行", () => {
    cfg.values.set("ai.enabled", true);
    vi.stubEnv("DEEPSEEK_BUSINESS_REPORT_ENABLED", "false");
    expect(isAiOutboundEnabled("BUSINESS_REPORT")).toBe(false);
    expect(isAiOutboundEnabled("CONTRACT_SEARCH")).toBe(true);

    vi.stubEnv("DEEPSEEK_BUSINESS_REPORT_ENABLED", "true");
    expect(isAiOutboundEnabled("BUSINESS_REPORT")).toBe(true);
  });

  it("getConfig mock 未命中 key 返回 undefined 时按开启回退", () => {
    expect(isAiOutboundEnabled("CONTRACT_PREFILL")).toBe(true);
    expect(isAiOutboundEnabled("CONTRACT_REVIEW")).toBe(true);
    expect(isAiOutboundEnabled("CONTRACT_OCR")).toBe(true);
    expect(isAiOutboundEnabled("BUSINESS_REPORT")).toBe(true);
  });
});
