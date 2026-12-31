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
import { useDict } from "@/lib/client/dict-client";
import { downloadExcel } from "@/lib/client/excel-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useKeywordUrlSync } from "@/lib/client/use-keyword-url-sync";
import {
  buildPaymentColumns,
  extractPaymentListParams,
  type PaymentListRow
} from "./_components/payment-list-columns";

export default function PaymentsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // 全局搜索"查看全部"深链: ?keyword= 预填 ProTable 搜索表单, 首次 request 自动带上
  const initialKeyword = searchParams.get("keyword") ?? undefined;
  const { isMobile } = useResponsive();
  const statusEnum = useStatusValueEnum("payment");
  const methodDict = useDict("PAYMENT_RECEIVE_METHOD");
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
      <ProTable<PaymentListRow>
        formRef={formRef}
        rowKey="id"
        form={{ initialValues: { keyword: initialKeyword } }}
        search={{ labelWidth: "auto", defaultCollapsed: isMobile, layout: isMobile ? "vertical" : undefined }}
        scroll={{ x: 'max-content' }}
        pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
        cardBordered={false}
        sticky={isMobile}
        request={async (params) => {
          // 参数提取逻辑见 extractPaymentListParams (契约测试锁定):
          // dateRange 拆 receivedAtFrom/To, 预建计划开关系列化为显式 "true"/"false"
          const { apiParams, exportParams } = extractPaymentListParams(params);
          searchRef.current = exportParams;
          return makeListRequest<PaymentListRow>("/api/payments")(apiParams);
        }}
        columns={buildPaymentColumns({ isMobile, statusEnum, methodDict })}
        options={{
          density: !isMobile,
          fullScreen: !isMobile
        }}
      />
    </Page>
  );
}
