"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Checkbox, Collapse, Modal, Popconfirm, Radio, Select, Space, Spin, Tag, Typography } from "antd";
import { FileSearchOutlined, ReloadOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import type { PrefillFieldName } from "@/lib/validators/contract";
import type { ContractPrefillProposal, PrefillProposalField } from "@/server/services/ai/contract-prefill";
import { pollTaskResult, postAiJson, type ClientTaskStatus } from "@/lib/client/ai-task-poll";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { FilePreviewModal, type PreviewableAttachment } from "@/components/file/file-preview-modal";
export type PrefillAttachmentOption = PreviewableAttachment & { id: string; name: string; mimeType?: string; size?: number };
export type PrefillApplyResult = {
  values: Record<string, unknown>;
  customerLabel?: string;
  taskId: string;
  appliedFields: PrefillFieldName[];
};
type Props = {
  open: boolean;
  onClose: () => void;
  mode: "CREATE" | "EDIT";
  contractId?: string;
  attachments: PrefillAttachmentOption[];
  getCurrentValues: () => Record<string, unknown>;
  getCurrentDisplay: (name: PrefillFieldName) => string;
  isFieldTouched: (name: string) => boolean;
  isAutoTitle?: (value: string) => boolean;
  onApply: (result: PrefillApplyResult) => void;
};
const FIELD_LABELS: Record<string, string> = {
  customerId: "客户", contractNo: "合同编号", title: "合同标题", serviceType: "服务类型",
  signDate: "签订日期", startDate: "服务起期", endDate: "服务止期",
  totalAmount: "含税合同总额", taxRate: "税率", paymentMethod: "付款方式", remark: "备注"
};
const DATE_FIELDS = new Set<string>(["signDate", "startDate", "endDate"]);
const OCR_MIMES = new Set([
  "application/pdf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "image/jpeg", "image/png"
]);
function stageLabel(stage: string | null, status: string): string {
  if (status === "PENDING" || stage === "QUEUED") return "排队等待处理…";
  return "正在识别原件并核验合同要素…";
}
export function ContractPrefillModal(props: Props) {
  const { open, onClose, mode, contractId, attachments, getCurrentValues, getCurrentDisplay, isFieldTouched, isAutoTitle, onApply } = props;
  const { isMobile } = useResponsive();
  const supportedAttachments = useMemo(() => attachments.filter((a) => a.mimeType && OCR_MIMES.has(a.mimeType)), [attachments]);
  const [selectedId, setSelectedId] = useState<string | undefined>(supportedAttachments[0]?.id);
  const [proposal, setProposal] = useState<ContractPrefillProposal | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [customerChoice, setCustomerChoice] = useState<string | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [stageText, setStageText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ attachment: PreviewableAttachment; page: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    if (!selectedId || !supportedAttachments.some((a) => a.id === selectedId)) {
      setSelectedId(supportedAttachments[0]?.id);
      setProposal(null);
    }
  }, [open, supportedAttachments, selectedId]);
  useEffect(() => {
    if (open) return;
    abortRef.current?.abort();
    setRunning(false);
    setProposal(null);
    setChecked({});
    setCustomerChoice(undefined);
    setError(null);
    setStageText("");
  }, [open]);
  const closeModal = () => {
    abortRef.current?.abort();
    setRunning(false);
    setProposal(null);
    setChecked({});
    setCustomerChoice(undefined);
    setError(null);
    setStageText("");
    onClose();
  };
  const start = async (reextract = false) => {
    if (!selectedId || running) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setError(null);
    setStageText("正在提交识别任务…");
    try {
      const enq = await postAiJson<{ taskId: string; status: string; reused: boolean }>("/api/contracts/ai-prefill", {
        attachmentId: selectedId,
        mode,
        ...(contractId ? { contractId } : {}),
        ...(reextract ? { reextract: true, force: true } : {})
      }, controller.signal);
      const { result } = await pollTaskResult<ContractPrefillProposal>(enq.taskId, {
        signal: controller.signal,
        onUpdate: (v: ClientTaskStatus) => setStageText(stageLabel(v.stage, v.status))
      });
      setProposal(result);
      const nextChecked: Record<string, boolean> = {};
      const currentValues = getCurrentValues() ?? {};
      for (const f of result.fields) {
        const cur = currentValues[f.name];
        const nonEmpty = cur !== undefined && cur !== null && cur !== "";
        const replaceableDefault = !nonEmpty || f.name === "taxRate" || (f.name === "title" && Boolean(isAutoTitle?.(String(cur))));
        nextChecked[f.name] = f.applicable && mode === "CREATE" && !isFieldTouched(f.name) && replaceableDefault;
      }
      const customerField = result.fields.find((f) => f.name === "customerId");
      nextChecked.customerId = mode === "CREATE" && Boolean(customerField?.applicable && customerField.value) && !isFieldTouched("customerId") && !currentValues.customerId;
      setChecked(nextChecked);
      setCustomerChoice(
        customerField?.applicable && typeof customerField.value === "string"
          ? customerField.value
          : undefined
      );
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setError((e as Error).message || "识别失败，请重试");
    } finally {
      if (abortRef.current === controller) setRunning(false);
    }
  };
  const openEvidence = (attachmentId: string, page: number, fallbackName: string) => {
    const att = attachments.find((a) => a.id === attachmentId) ?? supportedAttachments.find((a) => a.id === attachmentId) ?? { id: attachmentId, name: fallbackName, mimeType: "application/pdf" };
    setPreview({ attachment: att, page });
  };
  const selectedCustomerOption = proposal?.customerCandidates.find((c) => c.id === customerChoice);
  const canCheckCustomer = mode === "CREATE" && Boolean(customerChoice || proposal?.fields.find((f) => f.name === "customerId")?.value);
  const selectedCount = proposal
    ? proposal.fields.filter((f) => f.applicable && f.name !== "customerId" && checked[f.name]).length + (canCheckCustomer && checked.customerId ? 1 : 0)
    : 0;
  const apply = () => {
    if (!proposal) return;
    const values: Record<string, unknown> = {};
    const appliedFields: PrefillFieldName[] = [];
    for (const f of proposal.fields) {
      if (f.name === "customerId") continue;
      if (!f.applicable || !checked[f.name] || f.value === null) continue;
      values[f.name] = DATE_FIELDS.has(f.name) ? dayjs(String(f.value)) : f.value;
      appliedFields.push(f.name);
    }
    let customerLabel: string | undefined;
    if (mode === "CREATE" && canCheckCustomer && checked.customerId) {
      const customerField = proposal.fields.find((f) => f.name === "customerId");
      const chosen = customerChoice ?? (typeof customerField?.value === "string" ? customerField.value : undefined);
      if (chosen) {
        values.customerId = chosen;
        appliedFields.push("customerId");
        customerLabel = selectedCustomerOption?.name ?? customerField?.displayValue;
      }
    }
    if (appliedFields.length === 0) return;
    onApply({ values, ...(customerLabel ? { customerLabel } : {}), taskId: proposal.taskId, appliedFields });
    closeModal();
  };
  const renderEvidence = (attId: string, evidence: PrefillProposalField["evidence"]) => evidence ? (
    <div style={{ marginTop: 4 }}>
      <Button type="link" size="small" aria-label={`第 ${evidence.page} 页`} icon={<FileSearchOutlined />} style={{ padding: 0, height: "auto" }} onClick={() => openEvidence(attId, evidence.page, proposal?.originalName ?? "合同附件")}>
        第 {evidence.page} 页
      </Button>
      <Typography.Text type="secondary" style={{ fontSize: 12, display: "block", overflowWrap: "anywhere" }}>
        {evidence.quote}
      </Typography.Text>
    </div>
  ) : null;
  const applicableFields = proposal?.fields.filter((f) => f.applicable && f.name !== "customerId") ?? [];
  const unavailableFields = proposal?.fields.filter((f) => !f.applicable) ?? [];
  return (
    <>
      <Modal
        open={open}
        title="从合同原件识别预填"
        onCancel={closeModal}
        width={isMobile ? "96vw" : 920}
        destroyOnHidden
        styles={{ body: { maxHeight: "70vh", overflowY: "auto" } }}
        footer={[
          <Button key="cancel" onClick={closeModal}>关闭</Button>,
          <Button key="apply" type="primary" disabled={!proposal || running || selectedCount === 0} onClick={apply}>
            应用所选（{selectedCount}）项
          </Button>
        ]}
      >
        <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <Select
              style={{ flex: "1 1 260px", minWidth: 0, maxWidth: "100%" }}
              value={selectedId}
              placeholder="选择已上传的合同附件"
              options={supportedAttachments.map((a) => ({ value: a.id, label: a.name }))}
              onChange={(id) => {
                abortRef.current?.abort();
                setRunning(false);
                setSelectedId(id);
                setProposal(null);
                setError(null);
              }}
            />
            <Button type={proposal ? "default" : "primary"} icon={<FileSearchOutlined />} loading={running} disabled={!selectedId} onClick={() => void start(false)}>
              {proposal ? "重新生成建议" : "识别并生成建议"}
            </Button>
            {proposal && (
              <Popconfirm title="重新读取原件并执行 OCR 与要素提取？" description="仅当原 PDF 识别有误时使用，会产生新的识别与模型调用。" onConfirm={() => void start(true)}>
                <Button size="small" icon={<ReloadOutlined />} disabled={running}>重新识别原件</Button>
              </Popconfirm>
            )}
          </div>
          {supportedAttachments.length === 0 && (
            <Alert type="info" showIcon title="请先在表单「合同附件」中上传 PDF、Word 或图片文件" />
          )}
          {running && <Alert type="info" showIcon icon={<Spin size="small" />} title={stageText || "正在处理…"} />}
          {error && <Alert type="warning" showIcon title={error} action={<Button size="small" onClick={() => void start(false)}>重试</Button>} />}
          {proposal && (
            <>
              <Space size="small" wrap>
                <Typography.Text type="secondary">来源：{proposal.originalName}（{proposal.pageCount} 页）</Typography.Text>
                {proposal.cached && <Tag color="default">复用已核验要素</Tag>}
                {proposal.mode === "EDIT" && <Tag color="orange">编辑模式默认不覆盖现有字段，请逐项勾选</Tag>}
              </Space>
              {proposal.partyRoleWarning && <Alert type="warning" showIcon title={proposal.partyRoleWarning} />}
              {mode === "CREATE" && (
                <div style={{ borderBottom: "1px solid rgba(0,0,0,0.08)", paddingBottom: 12 }}>
                  <Space align="start" style={{ width: "100%", justifyContent: "space-between" }} wrap>
                    <Checkbox checked={Boolean(checked.customerId)} disabled={!canCheckCustomer} onChange={(e) => setChecked((s) => ({ ...s, customerId: e.target.checked }))}>
                      客户
                    </Checkbox>
                    {proposal.customerCandidates.length > 0 ? (
                      <Radio.Group value={customerChoice} onChange={(e) => { setCustomerChoice(e.target.value); setChecked((s) => ({ ...s, customerId: true })); }} style={{ maxWidth: "100%" }}>
                        <Space orientation="vertical" size={4}>
                          {proposal.customerCandidates.map((c) => (
                            <Radio key={c.id} value={c.id} style={{ whiteSpace: "normal", alignItems: "flex-start" }}>
                              <span>{c.name}</span> <Typography.Text type="secondary" style={{ fontSize: 12 }}>（{c.matchReason}）</Typography.Text>
                            </Radio>
                          ))}
                        </Space>
                      </Radio.Group>
                    ) : (
                      <Typography.Text>{proposal.fields.find((f) => f.name === "customerId")?.displayValue ?? "请手动选择"}</Typography.Text>
                    )}
                  </Space>
                  {renderEvidence(proposal.attachmentId, proposal.fields.find((f) => f.name === "customerId")?.evidence ?? null)}
                </div>
              )}
              <Space orientation="vertical" size={0} style={{ width: "100%" }}>
                {applicableFields.map((f) => (
                  <div key={f.name} style={{ borderBottom: "1px solid rgba(0,0,0,0.06)", padding: "10px 0" }}>
                    <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "150px minmax(0,1fr) minmax(0,1fr)", gap: isMobile ? 4 : 12 }}>
                      <Checkbox checked={Boolean(checked[f.name])} onChange={(e) => setChecked((s) => ({ ...s, [f.name]: e.target.checked }))}>
                        <span style={{ fontWeight: 500 }}>{FIELD_LABELS[f.name] ?? f.name}</span>
                      </Checkbox>
                      <div style={{ overflowWrap: "anywhere" }}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>当前值</Typography.Text>
                        <div>{getCurrentDisplay(f.name) || "—"}</div>
                      </div>
                      <div style={{ overflowWrap: "anywhere" }}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>建议值</Typography.Text>
                        <div style={{ fontWeight: 500 }}>{f.displayValue}</div>
                      </div>
                    </div>
                    {f.warning && <Typography.Text type="warning" style={{ fontSize: 12, display: "block", marginTop: 4 }}>{f.warning}</Typography.Text>}
                    {renderEvidence(proposal.attachmentId, f.evidence)}
                  </div>
                ))}
              </Space>
              <Collapse
                ghost
                size="small"
                items={[
                  ...(unavailableFields.length > 0 ? [{
                    key: "unavailable",
                    label: `未自动填入的字段（${unavailableFields.length}）`,
                    children: (
                      <Space orientation="vertical" size="small" style={{ width: "100%" }}>
                        {unavailableFields.map((f) => (
                          <div key={f.name}>
                            <Tag>{FIELD_LABELS[f.name] ?? f.name}</Tag>
                            <Typography.Text>{f.displayValue}</Typography.Text>
                            {f.warning && <div style={{ color: "#ad6800", fontSize: 12, marginTop: 2 }}>{f.warning}</div>}
                          </div>
                        ))}
                      </Space>
                    )
                  }] : []),
                  ...(proposal.referenceOnly.length > 0 ? [{
                    key: "reference",
                    label: `原文参考信息（仅核对，不自动填入，${proposal.referenceOnly.length}）`,
                    children: (
                      <Space orientation="vertical" size="small" style={{ width: "100%" }}>
                        {proposal.referenceOnly.map((r, idx) => (
                          <div key={`${r.label}-${idx}`}>
                            <Typography.Text strong>{r.label}：</Typography.Text>
                            <span style={{ overflowWrap: "anywhere" }}>{r.rawText}</span>
                            <div style={{ fontSize: 12, color: "rgba(0,0,0,0.45)" }}>{r.reason}</div>
                            {r.evidence && (
                              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openEvidence(proposal.attachmentId, r.evidence!.page, proposal.originalName)}>
                                查看第 {r.evidence.page} 页原文
                              </Button>
                            )}
                          </div>
                        ))}
                      </Space>
                    )
                  }] : [])
                ]}
              />
            </>
          )}
        </Space>
      </Modal>
      <FilePreviewModal attachment={preview?.attachment ?? null} page={preview?.page} onClose={() => setPreview(null)} />
    </>
  );
}
export function toPrefillAttachmentOptions(items: unknown): PrefillAttachmentOption[] {
  if (!Array.isArray(items)) return [];
  const out: PrefillAttachmentOption[] = [];
  for (const item of items) {
    const rec = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const r = rec.response && typeof rec.response === "object" ? rec.response as Record<string, unknown> : rec;
    if (typeof r.id !== "string" || !r.id) continue;
    out.push({
      id: r.id,
      name: typeof r.name === "string" ? r.name : "附件",
      mimeType: typeof r.mimeType === "string" ? r.mimeType : "application/octet-stream",
      size: typeof r.size === "number" ? r.size : 0
    });
  }
  return out;
}
