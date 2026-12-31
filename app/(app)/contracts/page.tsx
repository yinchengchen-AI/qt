"use client";
import { ProTable, type ProFormInstance } from "@ant-design/pro-components";
import { Button, App as AntdApp } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import { useSession } from "next-auth/react";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { useStatusValueEnum } from "@/lib/client/use-status-enum";
import { makeListRequest } from "@/lib/client/use-list-request";
import { useRegionOptions } from "@/lib/client/use-region-options";
import { useDict, useDictLabelMap } from "@/lib/client/dict-client";
import { downloadExcel } from "@/lib/client/excel-client";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useKeywordUrlSync } from "@/lib/client/use-keyword-url-sync";
import { stripKeys } from "@/lib/shared/list-params";
import {
  buildContractColumns,
  extractContractSearchParams,
  type ContractListRow
} from "./_components/contract-list-columns";

export default function ContractsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // 全局搜索"查看全部"深链: ?keyword= 预填 ProTable 搜索表单, 首次 request 自动带上
  const initialKeyword = searchParams.get("keyword") ?? undefined;
  const { isMobile } = useResponsive();
  const statusEnum = useStatusValueEnum("contract");
  const serviceTypeDict = useDict("SERVICE_TYPE");
  const serviceTypeLabelMap = useDictLabelMap("SERVICE_TYPE");
  const searchRef = useRef<Record<string, unknown>>({});
  const formRef = useRef<ProFormInstance>(undefined);
  const { message } = AntdApp.useApp();
  const { data: session } = useSession();
  const canExport = hasPermissionInList(session?.user?.permissions, RESOURCE.CONTRACT, ACTION.EXPORT);
  const canCreate = hasPermissionInList(session?.user?.permissions, RESOURCE.CONTRACT, ACTION.CREATE);
  useKeywordUrlSync(initialKeyword, formRef);
  // 地区级联 options 走共享 hook (含"未知"节点, 见 lib/shared/region.ts); 失败时显式提示, 不再静默空面板
  const { regionOptions, regionError } = useRegionOptions();
  useEffect(() => {
    if (regionError) message.warning("地区数据加载失败，客户区域筛选暂不可用");
  }, [regionError, message]);

  const handleExport = async () => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(searchRef.current)) {
      if (v == null || v === "") continue;
      qs.set(k, String(v));
    }
    try {
      await downloadExcel(`/api/contracts/export${qs.toString() ? `?${qs}` : ""}`, "合同列表.xlsx");
      message.success("已开始下载，请稍候");
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <Page>
      <PageHeader
        title="合同管理"
        subtitle="覆盖合同全生命周期：草稿、生效、已完结；支持按客户、状态筛选"
        actions={
          <>
            {canExport && (
              <Button key="export" icon={<DownloadOutlined />} onClick={handleExport}>
                导出 Excel
              </Button>
            )}
            {canCreate && (
              <Button key="add" type="primary" onClick={() => router.push("/contracts/new")}>
                新建合同
              </Button>
            )}
          </>
        }
      />
      <ProTable<ContractListRow>
        formRef={formRef}
        rowKey="id"
        form={{ initialValues: { keyword: initialKeyword } }}
        search={{ labelWidth: "auto", defaultCollapsed: isMobile, layout: isMobile ? "vertical" : undefined }}
        scroll={{ x: 'max-content' }}
        pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
        cardBordered={false}
        sticky={isMobile}
        request={async (params) => {
          // 客户区域级联/筛选提取逻辑见 extractContractSearchParams (契约测试锁定);
          // dataIndex="region" 是虚拟字段, 拆成 4 个标量后从请求里剥掉
          const { regionParams, searchParams } = extractContractSearchParams(params);
          searchRef.current = searchParams;
          const apiParams = stripKeys({ ...params, ...regionParams }, ["region"]);
          return makeListRequest<ContractListRow>("/api/contracts")(apiParams);
        }}
        columns={buildContractColumns({ isMobile, statusEnum, serviceTypeDict, serviceTypeLabelMap, regionOptions })}
        options={{
          density: !isMobile,
          fullScreen: !isMobile
        }}
      />
    </Page>
  );
}
