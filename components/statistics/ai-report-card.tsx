"use client";

import { useEffect, useRef, useState } from "react";
import { ProCard } from "@ant-design/pro-components";
import { Alert, App as AntdApp, Button, Space, Tag, Tooltip, Typography } from "antd";
import { DislikeOutlined, LikeOutlined } from "@ant-design/icons";
import type { RangePreset } from "@/lib/shared/date-range";
import { fetchApiData } from "@/lib/client/fetch-api";
import { postAiJson } from "@/lib/client/ai-task-poll";
import type { AnalysisReport } from "@/lib/types/business-report";

type AiReportCardProps = {
  range?: RangePreset;
  from?: string;
  to?: string;
  year?: number;
  /** 可折叠模式（Dashboard 默认收起，点击生成时才请求）；默认 false 不影响统计总览页 */
  collapsible?: boolean;
  /** 可折叠模式下副标题展示当前数据区间 */
  periodLabel?: string;
};

export function AiReportCard({ range, from, to, year, collapsible = false, periodLabel }: AiReportCardProps) {
  const { message } = AntdApp.useApp();
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<"HELPFUL" | "INACCURATE" | null>(null);
  const requestSequence = useRef(0);
  const abortController = useRef<AbortController | null>(null);

  useEffect(() => () => abortController.current?.abort(), []);

  const load = async (force = false) => {
    const sequence = ++requestSequence.current;
    abortController.current?.abort();
    const controller = new AbortController();
    abortController.current = controller;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (year !== undefined) qs.set("year", String(year));
      if (range) qs.set("range", range);
      if (from) qs.set("from", from);
      if (to) qs.set("to", to);
      if (force) qs.set("force", "1");
      const result = await fetchApiData<AnalysisReport>(`/api/statistics/ai-report?${qs}`, { signal: controller.signal });
      if (sequence === requestSequence.current) {
        setReport(result);
        setFeedback(null);
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      if (sequence === requestSequence.current) setError((e as Error).message);
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  };

  const sendFeedback = async (value: "HELPFUL" | "INACCURATE") => {
    if (!report?.usageLogId || feedback) return;
    try {
      await postAiJson(`/api/ai/usage/${encodeURIComponent(report.usageLogId)}/feedback`, { feedback: value });
      setFeedback(value);
      void message.success("感谢反馈");
    } catch (e) {
      void message.error((e as Error).message || "反馈失败");
    }
  };

  return (
    <ProCard
      title="经营解读"
      subTitle={periodLabel ? `基于：${periodLabel}` : collapsible ? "按需生成，不自动调用模型" : undefined}
      collapsible={collapsible}
      defaultCollapsed={collapsible}
      style={{ marginBottom: 24 }}
      extra={(
        <Button size="small" loading={loading} onClick={() => void load(Boolean(report))}>
          {report ? "重新生成" : "生成经营解读"}
        </Button>
      )}
    >
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        {error ? <Alert type="error" showIcon title={error} /> : null}
        {report?.notice ? <Alert type="warning" showIcon title={report.notice} /> : null}
        {report ? (
          <>
            <Space size="small" wrap>
              <Tag color={report.source === "AI" ? "blue" : "default"}>
                {report.source === "AI" ? "AI 生成" : "规则摘要"}
              </Tag>
              <Typography.Text type="secondary">
                生成时间：{new Date(report.generatedAt).toLocaleString("zh-CN")}
              </Typography.Text>
            </Space>
            <Typography.Paragraph style={{ marginBottom: 0 }}>{report.summary}</Typography.Paragraph>
            {report.evidenceFacts && report.evidenceFacts.length > 0 ? (
              <Space size={4} wrap aria-label="引用指标">
                {report.evidenceFacts.map((f) => (
                  <Tag key={f.key} style={{ whiteSpace: "normal", height: "auto" }}>{f.label}：{f.valueText}</Tag>
                ))}
              </Space>
            ) : null}
            <section aria-label="关键发现">
              <Typography.Text strong>关键发现</Typography.Text>
              <ul>
                {report.keyFindings.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </section>
            <section aria-label="跟进建议">
              <Typography.Text strong>跟进建议</Typography.Text>
              <ul>
                {report.recommendations.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </section>
            {report.source === "AI" && report.usageLogId ? (
              <Space size="small">
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>解读是否有帮助？</Typography.Text>
                <Tooltip title="有帮助"><Button size="small" type="text" icon={<LikeOutlined />} style={feedback === "HELPFUL" ? { color: "#1677ff" } : undefined} onClick={() => void sendFeedback("HELPFUL")} /></Tooltip>
                <Tooltip title="不准确"><Button size="small" type="text" icon={<DislikeOutlined />} style={feedback === "INACCURATE" ? { color: "#cf1322" } : undefined} onClick={() => void sendFeedback("INACCURATE")} /></Tooltip>
              </Space>
            ) : null}
          </>
        ) : (
          <Typography.Text type="secondary">
            点击生成后，将基于当前授权范围内的指标生成解读
          </Typography.Text>
        )}
      </Space>
    </ProCard>
  );
}
