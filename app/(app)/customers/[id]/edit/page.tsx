"use client";

import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Button } from "antd";
import { hasPermissionInList, RESOURCE, ACTION } from "@/lib/shared/permissions";
import { useGoBack } from "@/lib/client/navigation";
import useSWR from "swr";
import { FormPageSkeleton } from "@/components/ui/form-page-skeleton";
import { ErrorBox } from "@/components/ui/callout";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { CustomerForm, type CustomerFormValues } from "@/app/(app)/customers/_components/customer-form";

export default function EditCustomerPage() {
  const params = useParams();
  const id = String(params.id);
  const router = useRouter();
  const goBack = useGoBack("/customers");
  const { data: session, status: sessionStatus } = useSession();
  const me = (session?.user as { id?: string } | undefined)?.id;
  const isAdmin = (session?.user as { roleCode?: string } | undefined)?.roleCode === "ADMIN";
  const { data, isLoading, error, mutate } = useSWR<CustomerFormValues & { code: string }>(`/api/customers/${id}`);

  if (error) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑客户" />
        <ErrorBox title="客户加载失败" action={<Button size="small" onClick={() => void mutate()}>重试</Button>}>
          {(error as Error).message}
        </ErrorBox>
      </Page>
    );
  }
  if (sessionStatus !== "loading" && !hasPermissionInList(session?.user?.permissions, RESOURCE.CUSTOMER, ACTION.UPDATE)) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑客户" />
        <ErrorBox title="无权限">当前账号没有 CUSTOMER.UPDATE 权限，仅可查看客户资料。</ErrorBox>
      </Page>
    );
  }

  if (!isLoading && data && !isAdmin && data.ownerUserId !== me) {
    return (
      <Page compact>
        <PageHeader back={goBack} title="编辑客户" />
        <ErrorBox title="无权限">仅客户负责人或管理员可编辑该客户</ErrorBox>
      </Page>
    );
  }

  if (isLoading || !data) {
    return (
      <CustomerForm
        mode="edit"
        title="编辑客户"
        back={goBack}
        submitText="保存"
        onSubmit={async () => ({ ok: false, message: "数据加载中，请稍候再试" })}
      >
        <FormPageSkeleton />
      </CustomerForm>
    );
  }

  return (
    <CustomerForm
      mode="edit"
      title={`编辑 ${data.name ?? ""}`}
      subtitle={`客户编号 ${data.code} 不可修改；创建人、创建时间等元信息请到详情页查看`}
      submitText="保存"
      back={goBack}
      initialValues={data}
      onSubmit={async (values: CustomerFormValues) => {
        const res = await fetch(`/api/customers/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(values)
        });
        const j = await res.json();
        if (j.code !== 0) {
          return { ok: false, message: j.message, errorCode: j.errorCode, details: j.details };
        }
        router.push(`/customers/${id}`);
        return { ok: true };
      }}
    />
  );
}
