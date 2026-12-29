"use client";

import { useCallback, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  App as AntdApp,
  Button,
  Checkbox,
  Input,
  Modal,
  Typography,
} from 'antd';

export type EntityDeleteButtonProps = {
  entity: 'customer' | 'contract';
  id: string;
  children?: ReactNode;
  onDeleted?: () => void;
};

type BlockingItem = { label: string; count: number };

type ContractPrecheckData = {
  attachments: number;
  draftInvoices: number;
  plannedPayments: number;
  blocking: BlockingItem[];
  canDeleteDirectly: boolean;
  canCascadeDelete: boolean;
};

type CustomerPrecheckData = {
  canDelete: boolean;
  blocking: BlockingItem[];
  closedContractCount: number;
  message: string;
};

type PrecheckState =
  | { entity: 'contract'; targetKey: string; data: ContractPrecheckData }
  | { entity: 'customer'; targetKey: string; data: CustomerPrecheckData };

type ApiEnvelope = {
  code?: number;
  message?: string;
  data?: unknown;
  details?: unknown;
};

type PrecheckFetchResult =
  | { ok: true; value: PrecheckState }
  | { ok: false; message: string };

function entityBaseUrl(entity: 'customer' | 'contract', id: string): string {
  const segment = entity === 'contract' ? 'contracts' : 'customers';
  return `/api/${segment}/${encodeURIComponent(id)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function toBlockingItems(value: unknown): BlockingItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRecord)
    .map((item) => ({
      label: typeof item.label === 'string' ? item.label : '未知阻碍项',
      count: toCount(item.count),
    }));
}

function normalizePrecheck(
  entity: 'customer' | 'contract',
  targetKey: string,
  raw: unknown,
): PrecheckState {
  const data = isRecord(raw) ? raw : {};
  if (entity === 'contract') {
    return {
      entity: 'contract',
      targetKey,
      data: {
        attachments: toCount(data.attachments),
        draftInvoices: toCount(data.draftInvoices),
        plannedPayments: toCount(data.plannedPayments),
        blocking: toBlockingItems(data.blocking),
        canDeleteDirectly: data.canDeleteDirectly === true,
        canCascadeDelete: data.canCascadeDelete === true,
      },
    };
  }
  return {
    entity: 'customer',
    targetKey,
    data: {
      canDelete: data.canDelete === true,
      blocking: toBlockingItems(data.blocking),
      closedContractCount: toCount(data.closedContractCount),
      message: typeof data.message === 'string' ? data.message : '',
    },
  };
}

async function fetchPrecheck(
  entity: 'customer' | 'contract',
  id: string,
): Promise<PrecheckFetchResult> {
  const res = await fetch(`${entityBaseUrl(entity, id)}/delete-precheck`, {
    credentials: 'include',
  });
  const json = (await res.json()) as ApiEnvelope | null;
  if (!res.ok || !json || json.code !== 0) {
    return { ok: false, message: json?.message || '预检失败' };
  }
  return { ok: true, value: normalizePrecheck(entity, `${entity}:${id}`, json.data) };
}

function invokeDeletedCallback(onDeleted: (() => void) | undefined): void {
  if (!onDeleted) return;
  try {
    const returned: unknown = onDeleted();
    if (
      returned !== null &&
      (typeof returned === 'object' || typeof returned === 'function') &&
      typeof (returned as { then?: unknown }).then === 'function'
    ) {
      void Promise.resolve(returned).catch(() => undefined);
    }
  } catch {
    // 删除已在服务端成功，回调异常不反向提示为删除失败
  }
}

function BlockingList({ items }: { items: BlockingItem[] }) {
  return (
    <ul style={{ margin: 0, paddingInlineStart: 20 }}>
      {items.map((item, index) => (
        <li key={`${item.label}-${index}`}>
          {item.label}：{item.count}
        </li>
      ))}
    </ul>
  );
}

export function EntityDeleteButton(props: EntityDeleteButtonProps) {
  const { entity, id, children, onDeleted } = props;
  const { message } = AntdApp.useApp();

  const [loadingPrecheck, setLoadingPrecheck] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [precheckState, setPrecheckState] = useState<PrecheckState | null>(null);
  const [includeAtt, setIncludeAtt] = useState(true);
  const [includeDraft, setIncludeDraft] = useState(true);
  const [reasonText, setReasonText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const precheckBusyRef = useRef(false);
  const submittingRef = useRef(false);
  const targetKey = `${entity}:${id}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  const openPrecheck = useCallback(async () => {
    if (precheckBusyRef.current) return;
    const requestTargetKey = targetKey;
    precheckBusyRef.current = true;
    setLoadingPrecheck(true);
    try {
      const result = await fetchPrecheck(entity, id);
      if (targetKeyRef.current !== requestTargetKey) return;
      if (!result.ok) {
        message.error(result.message || '预检失败');
        return;
      }
      setPrecheckState(result.value);
      setIncludeAtt(true);
      setIncludeDraft(true);
      setReasonText('');
      setModalOpen(true);
    } catch {
      if (targetKeyRef.current === requestTargetKey) {
        message.error('预检请求失败，请检查网络后重试');
      }
    } finally {
      precheckBusyRef.current = false;
      setLoadingPrecheck(false);
    }
  }, [entity, id, message, targetKey]);

  const handleTriggerClick = useCallback(() => {
    void openPrecheck();
  }, [openPrecheck]);

  const submitDelete = useCallback(async () => {
    if (
      submittingRef.current ||
      !precheckState ||
      precheckState.entity !== entity ||
      precheckState.targetKey !== targetKey
    ) {
      return;
    }
    const confirmDisabled =
      precheckState.entity === 'contract'
        ? precheckState.data.blocking.length > 0
        : !precheckState.data.canDelete || precheckState.data.blocking.length > 0;
    if (confirmDisabled) return;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const reason = reasonText.trim() || undefined;
      const payload =
        precheckState.entity === 'contract'
          ? {
              reason,
              includeAttachments: includeAtt,
              includeDrafts: includeDraft,
            }
          : { reason };

      const res = await fetch(entityBaseUrl(entity, id), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as ApiEnvelope | null;
      if (res.ok && json?.code === 0) {
        message.success('已删除，可在系统 → 回收与归档中恢复');
        setModalOpen(false);
        invokeDeletedCallback(onDeleted);
        return;
      }

      const detailReason =
        json && isRecord(json.details) ? json.details.reason : undefined;
      if (detailReason === 'CASCADE_REQUIRED') {
        try {
          const refreshed = await fetchPrecheck(entity, id);
          if (refreshed.ok && refreshed.value.targetKey === targetKeyRef.current) {
            setPrecheckState(refreshed.value);
          } else if (!refreshed.ok) {
            message.error(refreshed.message);
          }
        } catch {
          message.error('刷新删除预检失败，请稍后重试');
        }
        message.warning('请先确认是否一并删除附件/草稿后再试');
      } else {
        message.error(json?.message || '删除失败');
      }
    } catch {
      message.error('删除请求失败，请检查网络后重试');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    entity,
    id,
    includeAtt,
    includeDraft,
    message,
    onDeleted,
    precheckState,
    reasonText,
    targetKey,
  ]);

  const confirmDisabled =
    !precheckState || precheckState.targetKey !== targetKey
      ? true
      : precheckState.entity === 'contract'
        ? precheckState.data.blocking.length > 0
        : !precheckState.data.canDelete || precheckState.data.blocking.length > 0;

  const trigger = children ? (
    <span onClick={handleTriggerClick} style={{ display: 'inline-flex' }}>
      {children}
    </span>
  ) : (
    <Button danger loading={loadingPrecheck} onClick={handleTriggerClick}>
      删除
    </Button>
  );

  return (
    <>
      {trigger}
      <Modal
        open={modalOpen && precheckState?.targetKey === targetKey}
        title="删除确认"
        okText="确认删除"
        cancelText="取消"
        width={560}
        okButtonProps={{ danger: true, loading: submitting, disabled: confirmDisabled }}
        onOk={() => {
          void submitDelete();
        }}
        onCancel={() => {
          if (!submitting) setModalOpen(false);
        }}
        closable={!submitting}
        keyboard={!submitting}
      >
        {precheckState?.entity === 'contract' ? (
          <div>
            {precheckState.data.blocking.length > 0 ? (
              <Alert
                type="error"
                showIcon
                title="合同存在硬阻碍，请走合同关闭流程"
                description={<BlockingList items={precheckState.data.blocking} />}
                style={{ marginBottom: 16 }}
              />
            ) : null}
            {precheckState.data.canDeleteDirectly ? (
              <div style={{ marginBottom: 12, color: '#666' }}>
                该合同无附件、草稿发票或回款计划，可直接软删除。
              </div>
            ) : null}
            {precheckState.data.attachments > 0 ? (
              <div style={{ marginBottom: 8 }}>
                <Checkbox
                  checked={includeAtt}
                  onChange={(e) => setIncludeAtt(e.target.checked)}
                >
                  一并删除 {precheckState.data.attachments} 个附件（软删，恢复合同时可一并恢复）
                </Checkbox>
              </div>
            ) : null}
            {precheckState.data.draftInvoices + precheckState.data.plannedPayments > 0 ? (
              <div style={{ marginBottom: 8 }}>
                <Checkbox
                  checked={includeDraft}
                  onChange={(e) => setIncludeDraft(e.target.checked)}
                >
                  一并删除 {precheckState.data.draftInvoices} 份草稿发票与{' '}
                  {precheckState.data.plannedPayments} 条回款计划
                </Checkbox>
              </div>
            ) : null}
          </div>
        ) : null}

        {precheckState?.entity === 'customer' ? (
          <div>
            {precheckState.data.message ? (
              <Typography.Paragraph style={{ marginBottom: 12 }}>
                {precheckState.data.message}
              </Typography.Paragraph>
            ) : null}
            {precheckState.data.blocking.length > 0 ? (
              <Alert
                type="error"
                showIcon
                title="存在不可删除的关联记录"
                description={<BlockingList items={precheckState.data.blocking} />}
                style={{ marginBottom: 16 }}
              />
            ) : null}
          </div>
        ) : null}

        <div style={{ marginTop: 16 }}>
          <div style={{ marginBottom: 8 }}>删除原因（选填）</div>
          <Input.TextArea
            rows={2}
            maxLength={200}
            showCount
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            placeholder="可填写删除原因，便于审计追溯"
          />
        </div>
      </Modal>
    </>
  );
}

export default EntityDeleteButton;
