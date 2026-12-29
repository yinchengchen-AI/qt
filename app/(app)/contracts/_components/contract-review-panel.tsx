"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, App as AntdApp, Button, Descriptions, Empty, List, Popconfirm, Segmented, Select, Space, Spin, Tag, Tooltip, Typography } from "antd";
import { DislikeOutlined, FileSearchOutlined, LikeOutlined, ReloadOutlined, RobotOutlined } from "@ant-design/icons";
import type { EvidenceRef } from "@/server/services/ai/grounding";
import type { ContractReviewResult } from "@/server/services/ai/contract-review";
import type { ReviewPageState } from "@/server/services/ai/orchestrator";
import { getAiJson, pollTaskResult, postAiJson } from "@/lib/client/ai-task-poll";
import { FilePreviewModal, type PreviewableAttachment } from "@/components/file/file-preview-modal";
import { RenewalModal } from "@/app/(app)/contracts/workbench/_components/renewal-modal";
type Segment = "terms" | "checks" | "drafts";
export function ContractReviewPanel({ contractId }: { contractId: string }) {
  const router = useRouter();
  const { message } = AntdApp.useApp();
  const [pageState, setPageState] = useState<ReviewPageState | null>(null);
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null);
  const [loadingPage, setLoadingPage] = useState(true);
  const [running, setRunning] = useState(false);
  const [stageText, setStageText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [segment, setSegment] = useState<Segment>("terms");
  const [preview, setPreview] = useState<{ attachment: PreviewableAttachment; page: number } | null>(null);
  const [feedback, setFeedback] = useState<"HELPFUL" | "INACCURATE" | null>(null);
  const [renewOpen, setRenewOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const autoResumedRef = useRef(false);
  const loadState = useCallback(async (attachmentId?: string, silent = false) => {
    if (!silent) setLoadingPage(true);
    try {
      const qs = attachmentId ? `?attachmentId=${encodeURIComponent(attachmentId)}` : "";
      const data = await getAiJson<ReviewPageState>(`/api/contracts/${encodeURIComponent(contractId)}/ai-review${qs}`);
      setPageState(data);
      setSelectedAttachmentId(data.selectedAttachmentId);
      setFeedback(null);
    } catch (e) {
      setError((e as Error).message || "加载合同研判状态失败");
    } finally {
      if (!silent) setLoadingPage(false);
    }
  }, [contractId]);
  const watchTask = useCallback(async (taskId: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    setStageText("排队等待处理…");
    try {
      await pollTaskResult<ContractReviewResult>(taskId, {
        signal: controller.signal,
        onUpdate: (v) => {
          setStageText(v.status === "PENDING" ? "排队等待处理…" : "正在核对原文与履约数据并生成研判（首次需先做 OCR）…");
        }
      });
      await loadState(undefined, true);
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") {
        setError((e as Error).message || "合同研判失败");
        await loadState(undefined, true);
      }
    } finally {
      if (abortRef.current === controller) setRunning(false);
    }
  }, [loadState]);
  useEffect(() => {
    void loadState();
    return () => abortRef.current?.abort();
  }, [loadState]);
  useEffect(() => {
    const t = pageState?.task;
    if (!autoResumedRef.current && t && (t.status === "PENDING" || t.status === "RUNNING")) {
      autoResumedRef.current = true;
      void watchTask(t.id);
    }
  }, [pageState?.task, watchTask]);
  const generate = async (opts?: { force?: boolean; reextract?: boolean }) => {
    const attId = selectedAttachmentId ?? pageState?.defaultAttachmentId;
    if (!attId || running) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    setStageText("正在提交研判任务…");
    try {
      const enq = await postAiJson<{ taskId: string }>(`/api/contracts/${encodeURIComponent(contractId)}/ai-review`, {
        attachmentId: attId,
        ...(opts?.force ? { force: true } : {}),
        ...(opts?.reextract ? { reextract: true, force: true } : {})
      }, controller.signal);
      await pollTaskResult<ContractReviewResult>(enq.taskId, {
        signal: controller.signal,
        onUpdate: (v) => {
          setStageText(v.status === "PENDING" ? "排队等待处理…" : "正在核对原文与履约数据并生成研判（首次需先做 OCR）…");
        }
      });
      await loadState(attId, true);
      setFeedback(null);
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setError((e as Error).message || "生成合同研判失败");
    } finally {
      if (abortRef.current === controller) setRunning(false);
    }
  };
  const sendFeedback = async (value: "HELPFUL" | "INACCURATE") => {
    const logId = pageState?.task?.usageLogId;
    if (!logId || feedback) return;
    try {
      await postAiJson(`/api/ai/usage/${encodeURIComponent(logId)}/feedback`, { feedback: value });
      setFeedback(value);
      void message.success("感谢反馈");
    } catch (e) {
      void message.error((e as Error).message || "反馈失败");
    }
  };
  const openEvidence = (ev: EvidenceRef | null | undefined) => {
    if (!ev) return;
    const targetAttachmentId = selectedAttachmentId ?? pageState?.task?.result?.document.attachmentId;
    const att = pageState?.attachmentOptions.find((a) => a.id === targetAttachmentId)
      ?? (pageState?.task?.result?.document.attachmentId ? { id: pageState.task.result.document.attachmentId, name: pageState.task.result.document.originalName, mimeType: "application/pdf", size: 0 } : null);
    if (!att) return;
    setPreview({ attachment: { id: att.id, name: att.name, mimeType: att.mimeType, size: att.size }, page: ev.page });
  };
  const renderEvidence = (ev: EvidenceRef | null | undefined) => ev ? (
    <div style={{ marginTop: 4 }}>
      <Button type="link" size="small" aria-label={`第 ${ev.page} 页`} icon={<FileSearchOutlined />} style={{ padding: 0, height: "auto" }} onClick={() => openEvidence(ev)}>
        第 {ev.page} 页
      </Button>
      <Typography.Text type="secondary" style={{ fontSize: 12, display: "block", overflowWrap: "anywhere" }}>{ev.quote}</Typography.Text>
    </div>
  ) : null;
  const canAiRun = Boolean(pageState?.capabilities.configured && pageState.capabilities.enabled.review);
  const task = pageState?.task ?? null;
  const result = task?.status === "SUCCEEDED" ? task.result : null;
  const activeTask = task && (task.status === "PENDING" || task.status === "RUNNING") ? task : null;
  return (
    <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid rgba(0,0,0,0.08)" }}>
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Typography.Title level={5} style={{ margin: 0 }}>
            <RobotOutlined style={{ marginRight: 6 }} />合同研判（基于原件）
          </Typography.Title>
          {task?.usageLogId && result && (
            <Space size={4}>
              <Tooltip title="内容有帮助"><Button type="text" size="small" icon={<LikeOutlined />} style={feedback === "HELPFUL" ? { color: "#1677ff" } : undefined} onClick={() => void sendFeedback("HELPFUL")} /></Tooltip>
              <Tooltip title="内容不准确"><Button type="text" size="small" icon={<DislikeOutlined />} onClick={() => void sendFeedback("INACCURATE")} style={feedback === "INACCURATE" ? { color: "#cf1322" } : undefined} /></Tooltip>
            </Space>
          )}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <Select
            aria-label="选择研判原件"
            style={{ flex: "1 1 240px", minWidth: 0, maxWidth: "100%" }}
            placeholder="选择合同正文附件"
            value={selectedAttachmentId ?? undefined}
            disabled={running || !pageState || pageState.attachmentOptions.length === 0}
            options={(pageState?.attachmentOptions ?? []).map((a) => ({ value: a.id, label: `${a.name}${a.isDeliverable ? "（交付物）" : ""}` }))}
            onChange={(id) => {
              setSelectedAttachmentId(id);
              setError(null);
              void loadState(id);
            }}
          />
          <Button type="primary" icon={<ReloadOutlined />} loading={running} disabled={!canAiRun || !selectedAttachmentId} onClick={() => void generate({ force: Boolean(result) })}>
            {result ? "重新生成研判" : "生成合同研判"}
          </Button>
          {result && (
            <Popconfirm title="重新识别原件并完整重做研判？" description="仅在原 OCR 识别有误时使用，会产生新的 OCR 与模型费用。" onConfirm={() => void generate({ reextract: true })}>
              <Button size="small" disabled={running || !canAiRun}>重新识别原件</Button>
            </Popconfirm>
          )}
          {!canAiRun && pageState && <Tag color="default">AI 未配置或已停用</Tag>}
          {pageState && pageState.attachmentOptions.length === 0 && <Tag color="default">暂无可识别的合同附件</Tag>}
        </div>
        {loadingPage && !pageState && <div style={{ textAlign: "center", padding: 16 }}><Spin size="small" /></div>}
        {running && <Alert type="info" showIcon icon={<Spin size="small" />} title={stageText || "正在处理…"} />}
        {activeTask && !running && <Alert type="info" showIcon title="已有研判任务正在后台处理" action={<Button size="small" onClick={() => void watchTask(activeTask.id)}>继续查看进度</Button>} />}
        {error && <Alert type="warning" showIcon title={error} action={!running ? <Button size="small" onClick={() => void generate({ force: true })}>重试</Button> : undefined} />}
        {task?.status === "FAILED" && task.error && <Alert type="warning" showIcon title={task.error.message} />}
        {result && task && (
          <>
            {task.stale && (
              <Alert type="warning" showIcon title="合同字段、财务进度或原件已更新，当前研判可能已过期" action={<Button size="small" disabled={running} onClick={() => void generate({ force: true })}>更新研判</Button>} />
            )}
            <Alert type="info" title="综合研判" description={<span style={{ overflowWrap: "anywhere" }}>{result.summary}</span>} showIcon />
            {result.citedFacts.length > 0 && (
              <Space size={4} wrap>
                {result.citedFacts.map((f) => <Tag key={f.key} style={{ whiteSpace: "normal", height: "auto" }}>{f.label}：{f.valueText}</Tag>)}
              </Space>
            )}
            <Space wrap size="small">
              {pageState?.actions.canCreatePayment && <Link href={`/payments/new?contractId=${encodeURIComponent(contractId)}`}><Button size="small">登记/跟进回款</Button></Link>}
              {pageState?.actions.canCreateInvoice && <Link href={`/invoices/new?contractId=${encodeURIComponent(contractId)}`}><Button size="small">发起开票</Button></Link>}
              {pageState?.actions.canRenew && <Button size="small" onClick={() => setRenewOpen(true)}>发起续签</Button>}
              {pageState?.actions.canEditContract && <Link href={`/contracts/${encodeURIComponent(contractId)}/edit`}><Button size="small">核对并修改合同</Button></Link>}
            </Space>
            <Segmented
              value={segment}
              onChange={(v) => setSegment(v as Segment)}
              options={[
                { value: "terms", label: "条款要点" },
                { value: "checks", label: `一致性核查 (${result.consistencyChecks.length})` },
                { value: "drafts", label: `沟通草稿 (${result.drafts.length})` }
              ]}
            />
            {segment === "terms" && (
              <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
                {result.focusPoints.length > 0 && (
                  <div>
                    <Typography.Text strong>重点关注</Typography.Text>
                    <List
                      size="small"
                      dataSource={result.focusPoints}
                      renderItem={(item) => (
                        <List.Item style={{ paddingLeft: 0, alignItems: "flex-start" }}>
                          <div style={{ width: "100%" }}>
                            <Typography.Text strong>{item.title}</Typography.Text>
                            <div style={{ overflowWrap: "anywhere" }}>{item.detail}</div>
                            {renderEvidence(item.evidence)}
                          </div>
                        </List.Item>
                      )}
                    />
                  </div>
                )}
                <div>
                  <Typography.Text strong>金额与税务口径</Typography.Text>
                  <Descriptions size="small" column={{ xs: 1, sm: 2 }} style={{ marginTop: 6 }} items={result.keyTerms.amountTax.map((item, idx) => ({
                    key: `${item.label}-${idx}`,
                    label: item.label,
                    children: <div>{item.valueText}{item.warning ? <div style={{ fontSize: 12, color: "#ad6800" }}>{item.warning}</div> : null}{renderEvidence(item.evidence)}</div>
                  }))} />
                </div>
                <div>
                  <Typography.Text strong>付款安排（原文要素，不自动改计划）</Typography.Text>
                  {result.keyTerms.paymentSummary && <div style={{ marginTop: 4 }}>{result.keyTerms.paymentSummary.value}{renderEvidence(result.keyTerms.paymentSummary.evidence)}</div>}
                  {result.keyTerms.paymentMilestones.length === 0 && !result.keyTerms.paymentSummary && <div style={{ color: "rgba(0,0,0,0.45)", marginTop: 4 }}>未提取到可核验的付款节点</div>}
                  <List
                    size="small"
                    dataSource={result.keyTerms.paymentMilestones}
                    renderItem={(m) => (
                      <List.Item style={{ paddingLeft: 0 }}>
                        <div style={{ width: "100%" }}>
                          <Tag>{m.label}</Tag> <span>{[m.ratioOrAmountText, m.conditionText].filter(Boolean).join(" · ")}</span>
                          {renderEvidence(m.evidence)}
                        </div>
                      </List.Item>
                    )}
                  />
                </div>
                {result.keyTerms.renewal && (
                  <Alert
                    type={result.keyTerms.renewal.mode === "NO_CLAUSE_FOUND" ? "info" : "warning"}
                    title={<Space size="small" wrap><span>续签条款</span><Tag>{result.keyTerms.renewal.modeLabel}</Tag></Space>}
                    description={<div>{result.keyTerms.renewal.summary}{result.keyTerms.renewal.noticePeriodText ? <div>通知期限：{result.keyTerms.renewal.noticePeriodText}</div> : null}{renderEvidence(result.keyTerms.renewal.evidence)}</div>}
                    showIcon
                  />
                )}
                {result.keyTerms.obligations.length > 0 && (
                  <div>
                    <Typography.Text strong>关键条款原文</Typography.Text>
                    <List
                      size="small"
                      dataSource={result.keyTerms.obligations}
                      renderItem={(o) => (
                        <List.Item style={{ paddingLeft: 0 }}>
                          <div style={{ width: "100%" }}>
                            <Tag>{o.label}</Tag>
                            <div style={{ marginTop: 4, overflowWrap: "anywhere" }}>{o.quote}</div>
                            <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openEvidence(o.evidence)}>查看第 {o.evidence.page} 页</Button>
                          </div>
                        </List.Item>
                      )}
                    />
                  </div>
                )}
              </Space>
            )}
            {segment === "checks" && (
              result.consistencyChecks.length === 0
                ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未发现已核验原文要素与系统字段的确定性冲突" />
                : <List
                    dataSource={result.consistencyChecks}
                    renderItem={(c) => (
                      <List.Item style={{ paddingLeft: 0 }}>
                        <Alert
                          style={{ width: "100%" }}
                          type={c.severity === "WARNING" ? "warning" : "info"}
                          showIcon
                          title={c.title}
                          description={(
                            <div>
                              <Space size="middle" wrap style={{ marginBottom: 4 }}>
                                <span>系统值：{c.systemValueText}</span>
                                <span>原文值：{c.documentValueText}</span>
                              </Space>
                              <div>{c.explanation}</div>
                              {c.evidence.map((ev, i) => <div key={`${ev.page}-${i}`}>{renderEvidence(ev)}</div>)}
                            </div>
                          )}
                        />
                      </List.Item>
                    )}
                  />
            )}
            {segment === "drafts" && (
              result.drafts.length === 0
                ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无通过占位符校验的沟通草稿，可点击重新生成" />
                : <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
                    {result.drafts.map((d) => (
                      <div key={d.kind} style={{ borderBottom: "1px solid rgba(0,0,0,0.06)", paddingBottom: 12 }}>
                        <Tag color="blue">{d.label}</Tag>
                        <Typography.Paragraph copyable={{ text: d.text }} style={{ marginTop: 6, marginBottom: 4, overflowWrap: "anywhere" }}>{d.text}</Typography.Paragraph>
                        {d.citedFacts.length > 0 && <Typography.Text type="secondary" style={{ fontSize: 12 }}>依据：{d.citedFacts.map((f) => `${f.label}=${f.valueText}`).join("；")}</Typography.Text>}
                      </div>
                    ))}
                  </Space>
            )}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {result.cachedInputs.ocr && result.cachedInputs.extraction ? "已复用本地识别与要素结果 · " : ""}生成于 {new Date(result.generatedAt).toLocaleString("zh-CN")} · AI 辅助内容仅供核对，不作为自动业务指令
            </Typography.Text>
          </>
        )}
        {!loadingPage && pageState && !result && !running && !activeTask && task?.status !== "FAILED" && !error && (
          <Typography.Text type="secondary">点击「生成合同研判」读取选定合同正文；所有要点均附原文页码引文。</Typography.Text>
        )}
      </Space>
      <FilePreviewModal attachment={preview?.attachment ?? null} page={preview?.page} onClose={() => setPreview(null)} />
      <RenewalModal
        sourceContractId={renewOpen ? contractId : null}
        onClose={() => setRenewOpen(false)}
        onSuccess={(newContractId) => {
          setRenewOpen(false);
          router.push(`/contracts/${newContractId}`);
        }}
      />
    </div>
  );
}
