// AI 功能场景 code → 中文名统一映射（前后端共用，client-safe）。
// 与 server/services/ai/client.ts 的 AI_FEATURE 保持一致，未知 code 回退原字符串。
export const AI_FEATURE_LABELS: Record<string, string> = {
  CONTRACT_RISK_ANALYSIS: '合同风险分析（旧）',
  BUSINESS_REPORT: '经营解读',
  CONTRACT_OCR: '合同 OCR 识别',
  CONTRACT_EXTRACT: '合同要素提取',
  CONTRACT_PREFILL: '合同预填',
  CONTRACT_REVIEW: '合同深度研判',
};

export function aiFeatureLabel(code: string): string {
  return AI_FEATURE_LABELS[code] ?? code;
}
