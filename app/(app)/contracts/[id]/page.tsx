"use client";
import { ProCard, ProDescriptions, ProTable } from "@ant-design/pro-components";
import { Alert, App as AntdApp, Button, Checkbox, Empty, Form, Input, Modal, Select, Space, Tabs, Tag } from "antd";
import { CloudUploadOutlined, DeleteOutlined, FilePdfOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useGoBack } from "@/lib/client/navigation";
import type { Contract as ContractEntity } from "@/lib/types/entities";
import type { BillingStatus, PaymentProgressStatus } from "@/lib/types/enums";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { businessDaysUntilEnd, isContractPastEnd } from "@/lib/contract/schedule";
import { useState } from "react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DetailPageSkeleton } from "@/components/ui/detail-page-skeleton";
import { ErrorBox } from "@/components/ui/callout";
import { StatGrid } from "@/components/ui/stat-grid";
import { StatusTag } from "@/components/ui/status-tag";
import { useActionCall } from "@/lib/client/use-action-call";
import { openPrintWindow } from "@/lib/client/print-client";
import { CurrencyCell, DateTimeCell, PercentCell } from "@/components/ui/table-cells";
import { AttachmentList, type AttachmentItem } from "@/components/file/attachment-list";
import { PreviewableProFormUploadButton as UploadButton } from "@/components/file/pro-form-upload-button";
import { proCustomRequest } from "@/lib/client/upload-client";
import { useUserName } from "@/lib/client/user-lookup";
import { useDictLabelMap } from "@/lib/client/dict-client";
import { resolveDictLabel } from "@/lib/shared/dict-options";
import { PAYMENT_METHOD_MAP, BILLING_STATUS_MAP, PAYMENT_PROGRESS_STATUS_MAP, serviceTypeLabel } from "@/lib/shared/enum-maps";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useT } from "@/lib/shared/i18n";
import { formatCurrency } from "@/lib/shared/format";
import { OperationTimeline } from "@/app/(app)/contracts/[id]/_components/operation-timeline";
import { RiskReportView } from "@/app/(app)/contracts/_components/risk-report-view";
import { EntityDeleteButton } from '@/components/business/entity-delete-button';
import { InstallmentPlanSection } from "@/app/(app)/contracts/[id]/_components/installment-plan";

const DESC_COL = { xs: 1, sm: 1, md: 2, lg: 2, xl: 3 } as const;

type DeliverableAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
};

type Overview = {
  // 合同结构化交付物 (JSON 清单) 已下线; 留空数组做兼容占位
  deliverables: Array<{ id: string; name: string; type?: string; dueDate?: string; quantity?: number; unit?: string; remark?: string }>;
  // 合同交付物附件 (扁平列表, 仅 isDeliverable=true 的附件); 详情 tab 内上传
  deliverableAttachments: DeliverableAttachment[];
  invoices: Array<{ id: string; invoiceNo: string; status: string; amount: string; applyDate: string; actualIssueDate: string | null }>;
  payments: Array<{ id: string; paymentNo: string; status: string; amount: string; receiveDate: string }>;
  totals: { invoiceCount: number; paymentCount: number; totalAmount: number; invoicedAmount: number; paidAmount: number; billingStatus: BillingStatus; paymentStatus: PaymentProgressStatus };
  // 联动补盲预警 (Phase 3, 服务端与 daily-linkage-check job 同源判定)
  warnings: { noInvoice: boolean; invoicePaymentGap: boolean };
  // 续签链 (Phase 1.5)
  renewedFrom: { id: string; contractNo: string; status: string } | null;
  renewals: Array<{ id: string; contractNo: string; status: string }>;
};

// 交付物附件写权限: admin / 合同签订人 / 合同负责人
// 跟 server/storage/presign.ts: assertCanManageDeliverables 行为一致
function useCanManageContractDeliverables(contract: ContractEntity | undefined): boolean {
  const { data: session } = useSession();
  const role = (session?.user as { roleCode?: string } | undefined)?.roleCode;
  if (role === "ADMIN") return true;
  const me = (session?.user as { id?: string } | undefined)?.id;
  if (!me || !contract) return false;
  return contract.signerId === me || contract.ownerUserId === me;
}

function SignerName({ id }: { id: string | null | undefined }) {
  const name = useUserName(id, "—");
  return <span>{name}</span>;
}

// 合同交付物 tab: 合同实际交付的文件 (报告 / 证书 / 培训材料 等) 全部在详情页内上传
// 不再有结构化清单; canManage 控制上传 / 删除按钮 (admin / 合同签订人 / 合同负责人)
function DeliverablesTab({
  id,
  contract,
  overview,
  onRefresh
}: {
  id: string;
  contract: ContractEntity;
  overview: Overview | undefined;
  onRefresh: () => void;
}) {
  const t = useT();
  const { message } = AntdApp.useApp();
  const canManage = useCanManageContractDeliverables(contract);
  const attachments = overview?.deliverableAttachments ?? [];

  const items: AttachmentItem[] = attachments.map((a) => ({
    id: a.id,
    name: a.name,
    mimeType: a.mimeType,
    size: a.size
  }));

  const handleDelete = async (item: AttachmentItem) => {
    const res = await fetch(`/api/files/${item.id}`, { method: "DELETE", credentials: "include" });
    const j = await res.json();
    if (j.code !== 0) throw new Error(j.message || "删除失败");
    void message.success("附件已删除");
    onRefresh();
  };

  // 交付物附件上传: 包一层 customRequest, 完成后调 onRefresh 刷新列表
  // antd Upload 的 options 类型较复杂, 用 unknown 接收再窄化为最小子集; proCustomRequest 内部用 any 透传
  const customRequest = (options: unknown): void => {
    const opts = options as { file?: File; onSuccess?: (response: unknown) => void; onError?: (err: Error) => void };
    const file = opts?.file;
    if (!file) {
      opts?.onError?.(new Error("空文件"));
      return;
    }
    const inner = proCustomRequest({ contractId: id, isDeliverable: true });
    void (async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          // 包装 onSuccess/onError, 走完之后调外层回调
          inner({
            file,
            onSuccess: (res: unknown) => { opts?.onSuccess?.(res); resolve(); },
            onError: (err: Error) => { opts?.onError?.(err); reject(err); }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 透传给 proCustomRequest (内部用 any options)
          } as any);
        });
        void message.success("附件已上传");
        onRefresh();
      } catch (e) {
        void message.error((e as Error).message || "上传失败，请重试");
      }
    })();
  };

  return (
    <ProCard>
      {!canManage ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t("contract.deliverable.manageHint")}
        />
      ) : null}
      <AttachmentList
        items={items}
        allowDelete={canManage}
        allowPreview
        showHeader={items.length > 0}
        emptyText={t("contract.deliverable.emptyAttachments")}
        customDelete={handleDelete}
      />
      {canManage ? (
        <div style={{ marginTop: 12 }}>
          <UploadButton
            name="deliverable_upload"
            label={
              <Space size={4}>
                <CloudUploadOutlined />
                <span>{t("contract.deliverable.uploadHint")}</span>
              </Space>
            }
            max={20}
            fieldProps={{
              name: "file",
              customRequest
            }}
          />
        </div>
      ) : null}
    </ProCard>
  );
}

export default function ContractDetailPage() {
  const params = useParams();
  const id = String(params.id);
  const router = useRouter();
  const goBack = useGoBack("/contracts");
  const { isMobile } = useResponsive();
  const { data: contract, error, isLoading, mutate } = useSWR<ContractEntity>(`/api/contracts/${id}`);
  const { data: overview, mutate: mutateOverview } = useSWR<Overview>(`/api/contracts/${id}/overview`);
  const { data: session } = useSession();
  const { run } = useActionCall({ baseUrl: `/api/contracts/${id}`, reload: () => mutate() });
  const { message: msg, modal } = AntdApp.useApp();
  const [activeTab, setActiveTab] = useState("info");
  const serviceTypeLabelMap = useDictLabelMap("SERVICE_TYPE");
  // 发布/重开受控弹窗: 失败保留弹窗并在弹窗内展示后端错误, 成功后关闭并刷新
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSubmitting, setPublishSubmitting] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [eligibility, setEligibility] = useState<{ eligible: boolean; missing: string[] } | null>(null);
  const [publishForm] = Form.useForm<{ force?: boolean; reason?: string }>();
  const publishForce = Form.useWatch("force", publishForm);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenSubmitting, setReopenSubmitting] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);
  const [reopenForm] = Form.useForm<{ reason: string; reasonNote?: string }>();
  const reopenReason = Form.useWatch("reason", reopenForm);

  if (error) {
    return (
      <Page>
        <PageHeader back={goBack} title="合同详情" />
        <div style={{ marginTop: 12 }}>
          <ErrorBox
            title="加载失败"
            action={
              <Button size="small" onClick={() => mutate()}>
                重试
              </Button>
            }
          >
            {(error as Error).message}
          </ErrorBox>
        </div>
      </Page>
    );
  }
  if (isLoading || !contract) {
    return (
      <Page>
        <PageHeader back={goBack} title="合同详情" />
        <DetailPageSkeleton />
      </Page>
    );
  }

  const t = overview?.totals;

  // 状态机 3 态: DRAFT/ACTIVE/CLOSED. 业务基本无需手动操作, 自动化处理常见流转.
  // 这里只暴露 admin 兜底入口:
  //   - DRAFT: "检查是否可发布" 只读检查, 不直接发布(避免跟自动双轨);
  //     POST /publish 路由仍保留作应急, 但不在 UI 暴露按钮。
  //   - ACTIVE: 强制完结(terminated). completed / expired 已被 tickCompletionCandidates
  //     + tryAutoClose (开票+回款双足额) 自动覆盖, UI 不再让 admin 抢着生效。
  const can = (() => {
    const s = contract.status;
    if (s === "DRAFT") return ["check-publish"];
    if (s === "ACTIVE") return ["close"];
    return [];
  })();

  // 状态机提示: 合同已"开票+回款"双足额, 但 endDate 还没到, 处于"等自然到期"状态。
  // 满足条件: status=ACTIVE + endDate>=now + 已确认回款 >= total + 已开票 >= total (100% 足额)
  // 这种合同 tryAutoClose 会等 endDate<now 才关, 当前处于"等自然到期"过渡态, 加 tag 提示 admin。
  // 阈值与 tryAutoClose 同口径 (总额 100%), 是 UI 提示不是业务门。
  const settledPreExpiry = (() => {
    if (contract.status !== "ACTIVE") return false;
    if (!contract.endDate || isContractPastEnd(contract.endDate)) return false;
    const t = overview?.totals;
    if (!t) return false;
    const total = Number(t.totalAmount);
    if (!(total > 0)) return false;
    return Number(t.invoicedAmount) + 0.01 >= total && Number(t.paidAmount) + 0.01 >= total;
  })();
  const daysUntilExpiry = (() => {
    if (!contract.endDate) return null;
    return Math.max(0, businessDaysUntilEnd(contract.endDate));
  })();

  const handleClose = async () => {
    // UI 上"强制完结"按钮只剩这一条: 业务终止(terminated). completed / expired 由
    // tryAutoClose + tickCompletionCandidates 自动处理, 见 can() 注释。
    try {
      const res = await fetch(`/api/contracts/${id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ reason: "terminated" })
      });
      const j = await res.json();
      if (j.code !== 0) { msg.error(j.message); return; }
      msg.success("合同已完结 (terminated)");
      mutate();
    } catch (e) {
      msg.error((e as Error).message);
    }
  };
  // 只读检查: 调 GET /api/contracts/[id]/publish-eligibility, 告诉 admin 缺什么字段。
  // 不直接发布, 避免和 hourly tickPublishableDrafts 双轨; 补齐后下一次 tick 自动生效。
  const checkPublishEligibility = async () => {
    try {
      const res = await fetch(`/api/contracts/${id}/publish-eligibility`, { credentials: "include" });
      const j = await res.json();
      if (j.code !== 0) { msg.error(j.message); return; }
      const data = j.data as { status: string; eligible: boolean; missing: string[] };
      if (data.eligible) {
        msg.success(
          `合同满足自动发布条件, 下一次 tickPublishableDrafts (每小时) 会自动推到 ACTIVE`
        );
      } else {
        modal.error({
          title: "暂不可自动发布",
          content: (
            <div>
              <div style={{ marginBottom: 8 }}>缺失以下条件:</div>
              <ul style={{ paddingLeft: 20, margin: 0 }}>
                {data.missing.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
              <div style={{ marginTop: 12, color: "#999", fontSize: 12 }}>
                补齐后, 系统每小时自动评估; 编辑保存也会立即重评。
              </div>
            </div>
          )
        });
      }
    } catch (e) {
      msg.error((e as Error).message);
    }
  };
  const askClose = () => {
    modal.confirm({
      title: "强制完结合同 (业务终止)",
      okText: "确认完结",
      okButtonProps: { danger: true },
      cancelText: "取消",
      content: (
        <div style={{ paddingTop: 8 }}>
          <div>
            服务止期结束（东八区次日 0 点起）且开票净额、确认回款均达 100%（容差 0.01 元）时，系统才会自动完结（reviewComment
            记为 <code>completed</code>）；过期未结清不会自动强关。
          </div>
          <div style={{ marginTop: 8 }}>
            本按钮仅在业务需要"提前终止"时使用, reviewComment 将记为 <code>terminated</code>。
          </div>
        </div>
      ),
      onOk: handleClose
    });
  };
  const me = (session?.user as { id?: string } | undefined)?.id;
  const isAdmin = (session?.user as { roleCode?: string })?.roleCode === "ADMIN";
  // 完结补开/补录入口仅 ADMIN/FINANCE 可见 (与开票/回款新建页的 force 旁路口径一致)
  const roleCode = (session?.user as { roleCode?: string } | undefined)?.roleCode;
  const permissions = session?.user?.permissions ?? [];
  const canUpdateContract = hasPermissionInList(permissions, RESOURCE.CONTRACT, ACTION.UPDATE);
  const canDeleteContract = hasPermissionInList(permissions, RESOURCE.CONTRACT, ACTION.DELETE);
  const canCreateInvoice = hasPermissionInList(permissions, RESOURCE.INVOICE, ACTION.CREATE);
  const canCreatePayment = hasPermissionInList(permissions, RESOURCE.PAYMENT, ACTION.CREATE);
  const canExportContract = hasPermissionInList(permissions, RESOURCE.CONTRACT, ACTION.EXPORT);
  const canBackfill = roleCode === "ADMIN" || roleCode === "FINANCE";
  const canManageAttachments =
    isAdmin || (!!me && (contract.ownerUserId === me || contract.signerId === me));
  const allowed = isAdmin ? can : [];
  // 发布: DRAFT 且 (ADMIN 或 有 CONTRACT.UPDATE 的负责人) 可见"检查并发布"
  const canPublishContract =
    contract.status === "DRAFT" &&
    (isAdmin || (canUpdateContract && !!me && contract.ownerUserId === me));
  // 重开: CLOSED 且 ADMIN + CONTRACT.UPDATE (reopenContract 服务端仅放行 ADMIN)
  const canReopenContract = contract.status === "CLOSED" && isAdmin && canUpdateContract;

  // 打开发布弹窗: 先拉一次完整性检查, 在弹窗内预告缺失项 (只读提示, 后端仍会硬校验)
  const openPublishModal = async () => {
    setPublishError(null);
    setEligibility(null);
    publishForm.resetFields();
    setPublishOpen(true);
    try {
      const res = await fetch(`/api/contracts/${id}/publish-eligibility`, { credentials: "include" });
      const j = await res.json();
      if (j.code === 0) {
        const data = j.data as { status: string; eligible: boolean; missing: string[] };
        setEligibility({ eligible: data.eligible, missing: data.missing ?? [] });
      }
    } catch {
      // 预览失败不阻断发布, 提交时后端仍校验
    }
  };

  const submitPublish = async () => {
    const values = await publishForm.validateFields().catch(() => null);
    if (!values) return;
    const forceOn = isAdmin && publishForce === true;
    setPublishSubmitting(true);
    setPublishError(null);
    try {
      const res = await fetch(`/api/contracts/${id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          force: forceOn,
          ...(forceOn ? { reason: (values.reason ?? "").trim() } : {})
        })
      });
      const j = await res.json();
      if (j.code !== 0) {
        setPublishError(j.message || "发布失败");
        return;
      }
      msg.success("合同已发布 (ACTIVE)");
      setPublishOpen(false);
      publishForm.resetFields();
      await mutate();
      await mutateOverview();
    } catch (e) {
      setPublishError((e as Error).message || "发布失败，请重试");
    } finally {
      setPublishSubmitting(false);
    }
  };

  const openReopenModal = () => {
    setReopenError(null);
    reopenForm.resetFields();
    setReopenOpen(true);
  };

  const submitReopen = async () => {
    const values = await reopenForm.validateFields().catch(() => null);
    if (!values) return;
    setReopenSubmitting(true);
    setReopenError(null);
    try {
      const res = await fetch(`/api/contracts/${id}/reopen`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          reason: values.reason,
          reasonNote: values.reasonNote?.trim() || undefined
        })
      });
      const j = await res.json();
      if (j.code !== 0) {
        setReopenError(j.message || "重新打开失败");
        return;
      }
      msg.success("合同已重新打开 (ACTIVE)");
      setReopenOpen(false);
      reopenForm.resetFields();
      await mutate();
      await mutateOverview();
    } catch (e) {
      setReopenError((e as Error).message || "重新打开失败，请重试");
    } finally {
      setReopenSubmitting(false);
    }
  };

  const tabItems = [
    {
      key: "info",
      label: <span>概览</span>,
      children: (() => {
        // 概览收敛为 1 行 3 卡: 总额(带计数) / 已开票(进度+状态) / 已回款(进度+状态)
        // progress 除零保护: totalAmount>0 才给百分比; 状态 Tag 颜色沿用原独立卡片逻辑
        const total = t?.totalAmount ?? 0;
        const pct = (v: number) => (total > 0 ? (v / total) * 100 : 0);
        const statusTag = (status: string | undefined, map: Record<string, string>) => (
          <Tag
            color={status === "COMPLETED" ? "success" : status === "IN_PROGRESS" ? "processing" : "default"}
            style={{ marginInlineEnd: 0 }}
          >
            {map[status ?? "NOT_STARTED"] ?? status}
          </Tag>
        );
        return (
          <Space orientation="vertical" size={16} style={{ width: "100%" }}>
            {/* 联动补盲预警 (Phase 3): 超期未开票 / 开票-回款偏差 */}
            {overview?.warnings.noInvoice ? (
              <Alert
                type="warning"
                showIcon
                title="该合同生效已超过 30 天，仍无已开票发票"
                description="请确认服务进度并及时开票"
              />
            ) : null}
            {overview?.warnings.invoicePaymentGap ? (
              <Alert
                type="error"
                showIcon
                title="开票-回款偏差超过 20%"
                description="已开票金额与已确认回款差距较大且最新发票开具超 30 天，请跟进回款"
              />
            ) : null}
            {/* 续签链 (Phase 1.5): 续签自 / 续签至 */}
            {overview?.renewedFrom || (overview?.renewals && overview.renewals.length > 0) ? (
              <ProCard size="small">
                <Space wrap size={16}>
                  {overview.renewedFrom ? (
                    <span style={{ fontSize: 13 }}>
                      续签自：<Link href={`/contracts/${overview.renewedFrom.id}`}>{overview.renewedFrom.contractNo}</Link>
                      <Tag style={{ marginLeft: 6 }}>{overview.renewedFrom.status}</Tag>
                    </span>
                  ) : null}
                  {overview.renewals?.map((r) => (
                    <span key={r.id} style={{ fontSize: 13 }}>
                      续签至：<Link href={`/contracts/${r.id}`}>{r.contractNo}</Link>
                      <Tag style={{ marginLeft: 6 }}>{r.status}</Tag>
                    </span>
                  ))}
                </Space>
              </ProCard>
            ) : null}
            <StatGrid
              columns={3}
              items={[
                {
                  label: "合同总额",
                  value: formatCurrency(t?.totalAmount ?? 0),
                  description: `开票 ${t?.invoiceCount ?? 0} 张 · 回款 ${t?.paymentCount ?? 0} 笔`
                },
                {
                  label: "已开票",
                  value: formatCurrency(t?.invoicedAmount ?? 0),
                  progress: pct(t?.invoicedAmount ?? 0),
                  description: statusTag(t?.billingStatus, BILLING_STATUS_MAP)
                },
                {
                  label: "已回款",
                  value: formatCurrency(t?.paidAmount ?? 0),
                  progress: pct(t?.paidAmount ?? 0),
                  description: statusTag(t?.paymentStatus, PAYMENT_PROGRESS_STATUS_MAP)
                }
              ]}
            />
            {/* 风险分析区块 (Phase 4a): 报告与工作台抽屉同源 (RiskReportView), 不新增 Tab */}
            <ProCard title="风险分析" size="small">
              <RiskReportView contractId={id} />
            </ProCard>
          </Space>
        );
      })()
    },
    {
      key: "basic",
      label: "详细信息",
      children: (
        <ProCard>
          <ProDescriptions<ContractEntity> column={DESC_COL} dataSource={contract} columns={[
            { title: "合同编号", dataIndex: "contractNo" },
            { title: "标题", dataIndex: "title" },
            { title: "客户", dataIndex: "customerName" },
            { title: "负责人", dataIndex: "ownerUserId", render: (_, r) => r.ownerName || "—" },
            { title: "服务类型", dataIndex: "serviceType", render: (v: unknown) => resolveDictLabel(v as string, serviceTypeLabelMap, (c) => serviceTypeLabel(c)) },
            { title: "签订日", dataIndex: "signDate", valueType: "date", render: (_, r) => <DateTimeCell value={r.signDate as string} /> },
            { title: "起期", dataIndex: "startDate", valueType: "date", render: (_, r) => <DateTimeCell value={r.startDate as string} /> },
            { title: "止期", dataIndex: "endDate", valueType: "date", render: (_, r) => <DateTimeCell value={r.endDate as string} /> },
            { title: "合同总额", dataIndex: "totalAmount", render: (_, r) => <CurrencyCell value={r.totalAmount as string} /> },
            // 税率是 fraction (0.06);PercentCell 内部 v*100 → "6.00%",这里不能再 *100 否则变成 600.00%
            { title: "税率", dataIndex: "taxRate", render: (_, r) => <PercentCell value={r.taxRate as string} /> },
            { title: "税额", dataIndex: "taxAmount", render: (_, r) => <CurrencyCell value={r.taxAmount as string} /> },
            { title: "不含税金额", dataIndex: "amountExcludingTax", render: (_, r) => <CurrencyCell value={r.amountExcludingTax as string} /> },
            { title: "付款方式", dataIndex: "paymentMethod", render: (v) => PAYMENT_METHOD_MAP[v as string] ?? v },
            { title: "签订人", dataIndex: "signerId", render: (_, r) => <SignerName id={r.signerId as string | null} /> },
            // 备注: 自由文本, 可能很长 -> ProDescriptions 默认会换行; 跟 reviewComment (审批意见) 区分
            { title: "备注", dataIndex: "remark", render: (v) => v || "—" },
            { title: "状态", dataIndex: "status", render: (_, r) => <StatusTag status={r.status as string} domain="contract" /> }
          ]} />
          <InstallmentPlanSection plan={contract.installmentPlan} totalAmount={contract.totalAmount} />
        </ProCard>
      )
    },
    {
      key: "deliverables",
      label: <span>交付物 ({overview?.deliverableAttachments.length ?? 0})</span>,
          children: <DeliverablesTab id={id} contract={contract} overview={overview} onRefresh={() => { void mutateOverview(); }} />
    },
    {
      key: "invoices",
      label: <span>开票 ({t?.invoiceCount ?? 0})</span>,
      children: (
        <ProCard>
          {canCreateInvoice && (contract.status === "ACTIVE" || (contract.status === "CLOSED" && canBackfill)) && (
            <div style={{ textAlign: "right", marginBottom: 8 }}>
              <Button size="small" onClick={() => router.push(`/invoices/new?contractId=${id}`)}>
                {contract.status === "CLOSED" ? "补开发票" : "新建开票"}
              </Button>
            </div>
          )}
          {overview && overview.invoices.length > 0 ? (
            <ProTable
              rowKey="id"
              search={false}
              options={false}
              pagination={{ defaultPageSize: 10, size: isMobile ? "small" : "middle" }}
              dataSource={overview.invoices}
              scroll={{ x: 'max-content' }}
              sticky={isMobile}
              onRow={(r) => ({ onClick: () => router.push(`/invoices/${r.id}`), style: { cursor: "pointer" } })}
              columns={[
                { title: "发票号", dataIndex: "invoiceNo", width: 180, render: (v, r) => <Link href={`/invoices/${r.id}`} onClick={(e) => e.stopPropagation()}>{v}</Link> },
                { title: "金额", dataIndex: "amount", width: 140, render: (_, r) => <CurrencyCell value={r.amount as string} /> },
                { title: "申请日", dataIndex: "applyDate", width: 140, render: (_, r) => <DateTimeCell value={r.applyDate as string} /> },
                { title: "开票日", dataIndex: "actualIssueDate", width: 140, render: (v) => v ? <DateTimeCell value={v as string} /> : "—" },
                { title: "状态", dataIndex: "status", width: 100, render: (_, r) => <StatusTag status={r.status as string} domain="invoice" /> }
              ]} />
          ) : <Empty description="本合同暂无开票，可去开票管理新建" />}
        </ProCard>
      )
    },
    {
      key: "payments",
      label: <span>回款 ({t?.paymentCount ?? 0})</span>,
      children: (
        <ProCard>
          {canCreatePayment && (contract.status === "ACTIVE" || (contract.status === "CLOSED" && canBackfill)) && (
            <div style={{ textAlign: "right", marginBottom: 8 }}>
              <Button size="small" onClick={() => router.push(`/payments/new?contractId=${id}`)}>
                {contract.status === "CLOSED" ? "补录回款" : "登记回款"}
              </Button>
            </div>
          )}
          {overview && overview.payments.length > 0 ? (
            <ProTable
              rowKey="id"
              search={false}
              options={false}
              pagination={{ defaultPageSize: 10, size: isMobile ? "small" : "middle" }}
              dataSource={overview.payments}
              scroll={{ x: 'max-content' }}
              sticky={isMobile}
              onRow={(r) => ({ onClick: () => router.push(`/payments/${r.id}`), style: { cursor: "pointer" } })}
              columns={[
                { title: "回款单号", dataIndex: "paymentNo", width: 180, render: (v, r) => <Link href={`/payments/${r.id}`} onClick={(e) => e.stopPropagation()}>{v}</Link> },
                { title: "金额", dataIndex: "amount", width: 140, render: (_, r) => <CurrencyCell value={r.amount as string} /> },
                { title: "到账日", dataIndex: "receiveDate", width: 140, render: (_, r) => <DateTimeCell value={r.receiveDate as string} /> },
                { title: "状态", dataIndex: "status", width: 100, render: (_, r) => <StatusTag status={r.status as string} domain="payment" /> }
              ]} />
          ) : <Empty description="本合同暂无回款，可去回款管理登记" />}
        </ProCard>
      )
    },
    {
      key: "operations",
      label: <span>操作记录</span>,
      children: (
        <ProCard>
          <OperationTimeline contractId={id} />
        </ProCard>
      )
    },
    {
      key: "attachments",
      label: "附件",
      children: (
        <ProCard>
          <AttachmentList
            items={(contract.attachments ?? []).map((a) => ({
              id: a.id,
              name: a.name,
              mimeType: a.mimeType,
              size: a.size,
              // 历史数据 url 可能是 /upload/xxx 相对路径, 传 legacyUrl 让附件列表显示"历史链接已失效"标签
              // (当前 DB 已无 legacy 条目, 此处为防御性: 若以后又混进 legacy 数据, 至少不再让用户点坏按钮)
              legacyUrl: typeof a.url === "string" ? a.url : undefined
            }))}
            allowDelete={canManageAttachments}
            onDeleted={() => mutate()}
          />
        </ProCard>
      )
    }
  ];

  return (
    <Page>
      <PageHeader
        back={goBack}
        title={`${contract.title} · ${contract.contractNo}`}
        subtitle="合同 360 度视图：概览 / 详细信息 / 交付物 / 开票 / 回款 / 操作记录 / 附件"
        meta={
          <Space size={8} wrap>
            <StatusTag status={contract.status} domain="contract" />
            {settledPreExpiry && (
              <Tag color="green" title="开票+回款双足额, 等 endDate 到期后由 tryAutoClose 自动关闭">
                已结清, {daysUntilExpiry !== null ? `${daysUntilExpiry} 天后` : "endDate 到期"}自动关闭
              </Tag>
            )}
          </Space>
        }
        actions={
          <Space wrap>
            {canExportContract && <Button key="pdf" icon={<FilePdfOutlined />} onClick={() => openPrintWindow(`/api/contracts/${id}/pdf`)}>导出 PDF</Button>}
            {canUpdateContract && (isAdmin || (contract.status === "DRAFT" && contract.ownerUserId === me)) && (
              <Button onClick={() => router.push(`/contracts/${id}/edit`)}>编辑</Button>
            )}
            {canPublishContract && (
              <Button type="primary" onClick={() => void openPublishModal()}>检查并发布</Button>
            )}
            {canReopenContract && (
              <Button onClick={openReopenModal}>重新打开</Button>
            )}
            {canUpdateContract && allowed.map((a) => (
              <Button
                key={a}
                type="primary"
                onClick={
                  a === "close" ? askClose
                  : a === "check-publish" ? checkPublishEligibility
                  : () => run(a)
                }
              >
                {a === "check-publish" ? "检查是否可发布" : a === "close" ? "完结" : a}
              </Button>
            ))}
            {isAdmin && canDeleteContract && (
              <EntityDeleteButton
                entity="contract"
                id={id}
                onDeleted={() => router.push('/contracts')}
              >
                <Button danger icon={<DeleteOutlined />}>
                  删除
                </Button>
              </EntityDeleteButton>
            )}
          </Space>
        }
      />
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} />
      <Modal
        title="检查并发布合同"
        open={publishOpen}
        okText="确认发布"
        cancelText="取消"
        confirmLoading={publishSubmitting}
        onOk={() => void submitPublish()}
        onCancel={() => {
          if (publishSubmitting) return;
          setPublishOpen(false);
          setPublishError(null);
        }}
        destroyOnHidden
      >
        {eligibility && !eligibility.eligible ? (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 12 }}
            message="当前资料不完整，正常发布将被拒绝"
            description={
              <ul style={{ paddingLeft: 20, margin: 0 }}>
                {eligibility.missing.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            }
          />
        ) : (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message="发布后合同进入 ACTIVE，开票/回款将按该合同继续累计。"
          />
        )}
        {publishError ? (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} message={publishError} />
        ) : null}
        <Form form={publishForm} layout="vertical">
          {isAdmin ? (
            <Form.Item name="force" valuePropName="checked" initialValue={false}>
              <Checkbox>强制发布（跳过资料完整性校验，需填写原因）</Checkbox>
            </Form.Item>
          ) : null}
          {isAdmin && publishForce ? (
            <Form.Item
              name="reason"
              label="强制发布原因"
              rules={[{ required: true, whitespace: true, message: "请填写强制发布原因" }]}
            >
              <Input.TextArea maxLength={500} rows={3} placeholder="将写入审计日志" />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
      <Modal
        title="重新打开合同"
        open={reopenOpen}
        okText="确认重开"
        cancelText="取消"
        confirmLoading={reopenSubmitting}
        onOk={() => void submitReopen()}
        onCancel={() => {
          if (reopenSubmitting) return;
          setReopenOpen(false);
          setReopenError(null);
        }}
        destroyOnHidden
      >
        {reopenError ? (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} message={reopenError} />
        ) : null}
        <Form form={reopenForm} layout="vertical">
          <Form.Item
            name="reason"
            label="重开原因"
            rules={[{ required: true, message: "请选择重开原因" }]}
          >
            <Select
              options={[
                { value: "recovered_from_fake_close", label: "误关恢复" },
                { value: "data_correction", label: "数据修正" },
                { value: "reopen_for_payment", label: "补录回款" },
                { value: "other", label: "其他" }
              ]}
            />
          </Form.Item>
          <Form.Item
            name="reasonNote"
            label="补充说明"
            rules={reopenReason === "other" ? [{ required: true, whitespace: true, message: "选择其他原因时必须填写说明" }] : []}
          >
            <Input.TextArea maxLength={500} rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </Page>
  );
}
