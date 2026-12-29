export type AiProfileName = "EXTRACT" | "REVIEW" | "REPORT" | "SEARCH";
export type ReasoningEffort = "low" | "high" | "max";

export type ResolvedAiProfile = {
  name: AiProfileName;
  model: string;
  thinkingEnabled: boolean;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  maxTokens: number;
  timeoutMs: number;
  promptVersion: string;
};

export function resolveAiProfile(name: AiProfileName): ResolvedAiProfile {
  switch (name) {
    case "EXTRACT":
      return {
        name,
        model: process.env.DEEPSEEK_EXTRACT_MODEL?.trim() || "deepseek-flash",
        thinkingEnabled: false,
        temperature: 0,
        maxTokens: 8192,
        timeoutMs: 60_000,
        promptVersion: "contract-extract-v1"
      };
    case "REVIEW":
      return {
        name,
        model: process.env.DEEPSEEK_REVIEW_MODEL?.trim() || "deepseek-v4-pro",
        thinkingEnabled: true,
        reasoningEffort: "low",
        maxTokens: 16_384,
        timeoutMs: 150_000,
        promptVersion: "contract-review-v1"
      };
    case "REPORT":
      return {
        name,
        model: process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash",
        thinkingEnabled: false,
        temperature: 0.2,
        maxTokens: 1536,
        timeoutMs: 25_000,
        promptVersion: "business-report-facts-v1"
      };
    case "SEARCH":
      return {
        name,
        model: process.env.DEEPSEEK_MODEL?.trim() || "deepseek-flash",
        thinkingEnabled: false,
        temperature: 0,
        maxTokens: 1200,
        timeoutMs: 15_000,
        promptVersion: "contract-search-plan-v1"
      };
  }
}

function flagEnabled(raw: string | undefined): boolean {
  return raw !== "false";
}

export function isAiOutboundEnabled(feature: string): boolean {
  if (!flagEnabled(process.env.DEEPSEEK_ENABLED)) return false;
  if (feature === "BUSINESS_REPORT") return flagEnabled(process.env.DEEPSEEK_BUSINESS_REPORT_ENABLED);
  if (feature === "CONTRACT_OCR" || feature === "CONTRACT_EXTRACT" || feature === "CONTRACT_PREFILL") {
    return flagEnabled(process.env.DEEPSEEK_PREFILL_ENABLED) || flagEnabled(process.env.DEEPSEEK_REVIEW_ENABLED);
  }
  if (feature === "CONTRACT_REVIEW") return flagEnabled(process.env.DEEPSEEK_REVIEW_ENABLED);
  return true;
}
