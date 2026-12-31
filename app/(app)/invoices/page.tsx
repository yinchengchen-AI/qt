"use client";
import { ProTable, type ProFormInstance } from "@ant-design/pro-components";
import { Button, App as AntdApp } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import { useSession } from "next-auth/react";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { useRouter, useSearchParams } from "next/navigation";
import { useRef } from "react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { useStatusValueEnum } from "@/lib/client/use-status-enum";
import { makeListRequest } from "@/lib/client/use-list-request";
import { downloadExcel } from "@/lib/client/excel-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useKeywordUrlSync } from "@/lib/client/use-keyword-url-sync";
import {
  buildInvoiceColumns,
  extractInvoiceListParams,
  type InvoiceListRow
} from "./_components/invoice-list-columns";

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
      <ProTable<InvoiceListRow>
        formRef={formRef}
        rowKey="id"
        form={{ initialValues: { keyword: initialKeyword } }}
        search={{ labelWidth: "auto", defaultCollapsed: isMobile, layout: isMobile ? "vertical" : undefined }}
        scroll={{ x: 'max-content' }}
        pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
        cardBordered={false}
        sticky={isMobile}
        request={async (params) => {
          // 参数提取逻辑见 extractInvoiceListParams (契约测试锁定):
          // dateRange 拆 actualIssueDateFrom/To, 虚拟键不进请求
          const { apiParams, exportParams } = extractInvoiceListParams(params);
          searchRef.current = exportParams;
          return makeListRequest<InvoiceListRow>("/api/invoices")(apiParams);
        }}
        columns={buildInvoiceColumns({ isMobile, statusEnum })}
        options={{
          density: !isMobile,
          fullScreen: !isMobile
        }}
      />
    </Page>
  );
}
