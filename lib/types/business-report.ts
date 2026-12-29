export type BusinessReportSource = "AI" | "LOCAL";

export type AnalysisReport = {
  summary: string;
  keyFindings: string[];
  recommendations: string[];
  /** 报告引用的事实指标 (label + 权威格式化 valueText), 供卡片展示出处 */
  evidenceFacts?: Array<{ key: string; label: string; valueText: string }>;
  /** 本次展示对应的 AiUsageLog id (仅 AI 结果有), 供用户反馈质量 */
  usageLogId?: string | null;
  generatedAt: string;
  source: BusinessReportSource;
  model: string | null;
  cached: boolean;
  notice: string | null;
};
