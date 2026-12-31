"use client";
import { ProTable, type ProFormInstance } from "@ant-design/pro-components";
import { Button, App as AntdApp } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef } from "react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { StatusTag } from "@/components/ui/status-tag";
import { useStatusValueEnum } from "@/lib/client/use-status-enum";
import { makeListRequest } from "@/lib/client/use-list-request";
import { useDict } from "@/lib/client/dict-client";
import { downloadExcel } from "@/lib/client/excel-client";
import { CurrencyCell, DateTimeCell } from "@/components/ui/table-cells";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { RemoteEntitySelect } from "@/components/form/remote-entity-select";
import { useKeywordUrlSync } from "@/lib/client/use-keyword-url-sync";

type Row = {
  id: string;
  paymentNo: string;
  contractId: string;
  amount: string;
  method: string;
  receivedAt: string;
  bankRefNo: string;
  status: string;
  // 关联合同"上下文"(后端 list 已带出); 仅供"合同"列渲染合同号/标题/服务类型, 不含 deliverables
  contract?: { contractNo: string; title?: string | null; serviceType?: string | null } | null;
};

export default function PaymentsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // 全局搜索"查看全部"深链: ?keyword= 预填 ProTable 搜索表单, 首次 request 自动带上
  const initialKeyword = searchParams.get("keyword") ?? undefined;
  const { isMobile } = useResponsive();
  const statusEnum = useStatusValueEnum("payment");
  const methodDict = useDict("PAYMENT_RECEIVE_METHOD");
  const methodEnum = Object.fromEntries(methodDict.map((d) => [d.code, { text: d.label }]));
  const searchRef = useRef<Record<string, unknown>>({});
  const formRef = useRef<ProFormInstance>(undefined);
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canExport = hasPermissionInList(session?.user?.permissions, RESOURCE.PAYMENT, ACTION.EXPORT);
  const canCreate = hasPermissionInList(session?.user?.permissions, RESOURCE.PAYMENT, ACTION.CREATE);
  useKeywordUrlSync(initialKeyword, formRef);

  const handleExport = async () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(searchRef.current)) {
      if (v == null || v === "") continue;
      qs.set(k, String(v));
    }
    try {
      await downloadExcel(`/api/payments/export${qs.toString() ? `?${qs}` : ""}`, "回款列表.xlsx");
      message.success("导出已开始下载");
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <Page>
      <PageHeader
        title="回款管理"
        subtitle="登记银行到账、确认、对账与退款；按合同、发票、状态筛选"
        actions={
          <>
            {canExport && (
              <Button key="export" icon={<DownloadOutlined />} onClick={handleExport}>
                导出 Excel
              </Button>
            )}
            {canCreate && (
              <Button key="add" type="primary" onClick={() => router.push("/payments/new")}>
                登记回款
              </Button>
            )}
          </>
        }
      />
      <ProTable<Row>
        formRef={formRef}
        rowKey="id"
        form={{ initialValues: { keyword: initialKeyword } }}
        search={{ labelWidth: "auto", defaultCollapsed: isMobile, layout: isMobile ? "vertical" : undefined }}
        scroll={{ x: 'max-content' }}
        pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
        cardBordered={false}
        sticky={isMobile}
        request={async (params) => {
          searchRef.current = {
            keyword: params.keyword,
            status: params.status,
            contractId: params.contractId,
            invoiceId: params.invoiceId
          };
          return makeListRequest<Row>("/api/payments")(params);
        }}
        columns={[
          // 搜索专属列:仅在 ProTable 搜索表单里出现,数据来自 params.keyword
          { title: "关键词", dataIndex: "keyword", hideInTable: true, fieldProps: { placeholder: "回款号 / 银行流水号 / 客户名称" } },
          {
            title: "合同",
            dataIndex: "contractId",
            hideInTable: true,
            formItemRender: () => <RemoteEntitySelect entity="contract" placeholder="全部合同（按编号/标题搜索）" />
          },
          {
            title: "发票",
            dataIndex: "invoiceId",
            hideInTable: true,
            formItemRender: () => <RemoteEntitySelect entity="invoice" placeholder="全部已开发票（按发票号搜索）" />
          },
          {
            title: "回款号",
            dataIndex: "paymentNo",
            search: false,
            width: 200,
            fixed: !isMobile ? "left" : undefined,
            render: (_, r) => <Link href={`/payments/${r.id}`}>{r.paymentNo}</Link>
          },
          { title: "金额", dataIndex: "amount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.amount} /> },
          {
            title: "方式",
            dataIndex: "method",
            search: false,
            width: 100,
            valueEnum: methodEnum,
            render: (_, r) => methodDict.find((d) => d.code === r.method)?.label ?? r.method
          },
          { title: "到账日", dataIndex: "receivedAt", search: false, valueType: "dateTime", width: 180, render: (_, r) => <DateTimeCell value={r.receivedAt} /> },
          { title: "银行流水号", dataIndex: "bankRefNo", search: false, width: 200 },
          {
            // 合同上下文: 合同号(可跳转) + 标题 + 服务类型; 不掺杂交付物
            title: "合同",
            dataIndex: ["contract", "contractNo"],
            search: false,
            width: 240,
            render: (_: unknown, r: Row) => {
              const c = r.contract;
              if (!c) return <span style={{ color: "var(--qt-text-disabled)" }}>—</span>;
              return (
                <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.4 }}>
                  <Link href={`/contracts/${r.contractId}`}>{c.contractNo}</Link>
                  {c.title && <span style={{ fontSize: 12, color: "var(--qt-text-hint)" }}>{c.title}</span>}
                </div>
              );
            }
          },
          {
            title: "状态",
            dataIndex: "status",
            width: 100,
            valueEnum: statusEnum,
            render: (_, r) => <StatusTag status={r.status} domain="payment" />
          }
        ]}
        options={{
          density: !isMobile,
          fullScreen: !isMobile
        }}
      />
    </Page>
  );
}
