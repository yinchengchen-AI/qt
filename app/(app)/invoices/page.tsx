"use client";
import { ProTable, type ProFormInstance } from "@ant-design/pro-components";
import { Button, App as AntdApp, Tag } from "antd";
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
import { downloadExcel } from "@/lib/client/excel-client";
import { CurrencyCell, DateCell, PercentCell } from "@/components/ui/table-cells";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { RemoteEntitySelect } from "@/components/form/remote-entity-select";
import { useKeywordUrlSync } from "@/lib/client/use-keyword-url-sync";
import { INVOICE_TYPE_MAP } from "@/lib/shared/enum-maps";
import { splitDateRangeValue, stripKeys } from "@/lib/shared/list-params";

type Row = {
  id: string;
  // 正式号可空 (issue 前); applicationNo 申请单号始终非空
  invoiceNo: string | null;
  applicationNo: string;
  customerName: string;
  amount: string;
  taxRate: string;
  taxAmount: string;
  applyDate: string;
  actualIssueDate: string | null;
  status: string;
};

export default function InvoicesPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // 全局搜索"查看全部"深链: ?keyword= 预填 ProTable 搜索表单, 首次 request 自动带上
  const initialKeyword = searchParams.get("keyword") ?? undefined;
  const { isMobile } = useResponsive();
  const statusEnum = useStatusValueEnum("invoice");
  const searchRef = useRef<Record<string, unknown>>({});
  const formRef = useRef<ProFormInstance>(undefined);
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canExport = hasPermissionInList(session?.user?.permissions, RESOURCE.INVOICE, ACTION.EXPORT);
  const canCreate = hasPermissionInList(session?.user?.permissions, RESOURCE.INVOICE, ACTION.CREATE);
  useKeywordUrlSync(initialKeyword, formRef);

  const handleExport = async () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(searchRef.current)) {
      if (v == null || v === "") continue;
      qs.set(k, String(v));
    }
    try {
      await downloadExcel(`/api/invoices/export${qs.toString() ? `?${qs}` : ""}`, "开票列表.xlsx");
      message.success("已开始下载，请稍候");
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <Page>
      <PageHeader
        title="开票管理"
        subtitle="管理开票申请、审核、实际开票与红冲；支持按状态、客户、合同筛选"
        actions={
          <>
            {canExport && (
              <Button key="export" icon={<DownloadOutlined />} onClick={handleExport}>
                导出 Excel
              </Button>
            )}
            {canCreate && (
              <Button key="add" type="primary" onClick={() => router.push("/invoices/new")}>
                新建开票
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
          // valueType:"dateRange" 给 [start,end] 数组, 拆成 actualIssueDateFrom/To 两个标量
          const issueRange = splitDateRangeValue(params.actualIssueDateRange);
          const apiParams = stripKeys(
            {
              ...params,
              actualIssueDateFrom: issueRange.from,
              actualIssueDateTo: issueRange.to
            },
            ["actualIssueDateRange"]
          );
          searchRef.current = {
            keyword: params.keyword,
            status: params.status,
            contractId: params.contractId,
            customerId: params.customerId,
            invoiceType: params.invoiceType,
            actualIssueDateFrom: issueRange.from,
            actualIssueDateTo: issueRange.to
          };
          return makeListRequest<Row>("/api/invoices")(apiParams);
        }}
        columns={[
          // 搜索专属列:仅在 ProTable 搜索表单里出现,数据来自 params.keyword
          { title: "关键词", dataIndex: "keyword", hideInTable: true, fieldProps: { placeholder: "申请单号 / 发票号 / 客户名" } },
          {
            title: "合同",
            dataIndex: "contractId",
            hideInTable: true,
            formItemRender: () => <RemoteEntitySelect entity="contract" placeholder="全部合同（按编号/标题搜索）" />
          },
          {
            title: "客户",
            dataIndex: "customerId",
            hideInTable: true,
            formItemRender: () => <RemoteEntitySelect entity="customer" placeholder="全部客户（按名称/编号搜索）" />
          },
          {
            title: "发票类型",
            dataIndex: "invoiceType",
            hideInTable: true,
            valueType: "select",
            fieldProps: {
              options: Object.entries(INVOICE_TYPE_MAP).map(([value, label]) => ({ value, label })),
              placeholder: "全部类型",
              allowClear: true
            }
          },
          {
            // 实际开票日范围: valueType:dateRange 返回 [start,end], request 回调拆成 actualIssueDateFrom/To
            title: "实际开票日",
            dataIndex: "actualIssueDateRange",
            hideInTable: true,
            valueType: "dateRange",
            fieldProps: { placeholder: ["开始日期", "结束日期"] }
          },
          {
            title: "发票号",
            dataIndex: "invoiceNo",
            search: false,
            width: 200,
            fixed: !isMobile ? "left" : undefined,
            render: (_, r) =>
              r.invoiceNo ? (
                <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.4 }}>
                  <Link href={`/invoices/${r.id}`}>{r.invoiceNo}</Link>
                  <span style={{ fontSize: 12, color: "var(--qt-text-hint)" }}>{r.applicationNo}</span>
                </div>
              ) : (
                <span>
                  <Link href={`/invoices/${r.id}`}>{r.applicationNo}</Link>{" "}
                  <Tag color="gold" style={{ marginLeft: 4 }}>待开具</Tag>
                </span>
              )
          },
          { title: "客户", dataIndex: "customerName", search: false, width: 180 },
          { title: "金额(含税)", dataIndex: "amount", search: false, width: 140, render: (_, r) => <CurrencyCell value={r.amount} /> },
          { title: "税率", dataIndex: "taxRate", search: false, width: 80, render: (_, r) => <PercentCell value={r.taxRate} /> },
          { title: "税额", dataIndex: "taxAmount", search: false, width: 120, render: (_, r) => <CurrencyCell value={r.taxAmount} /> },
          { title: "申请日", dataIndex: "applyDate", search: false, valueType: "date", width: 120, render: (_, r) => <DateCell value={r.applyDate} /> },
          { title: "实际开票日", dataIndex: "actualIssueDate", search: false, valueType: "date", width: 120, render: (_, r) => <DateCell value={r.actualIssueDate} /> },
          {
            title: "状态",
            dataIndex: "status",
            width: 100,
            valueEnum: statusEnum,
            render: (_, r) => <StatusTag status={r.status} domain="invoice" />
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
