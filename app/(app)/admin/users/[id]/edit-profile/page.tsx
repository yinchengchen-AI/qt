"use client";
import { useParams } from "next/navigation";
import { useGoBack } from "@/lib/client/navigation";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { DetailPageSkeleton } from "@/components/ui/detail-page-skeleton";
import { ErrorBox } from "@/components/ui/callout";
import { ProfileWizard } from "@/app/(app)/admin/users/[id]/_components/profile-wizard";
import type { FullEmployeeProfileDto } from "@/lib/types/employee-profile";

export default function EditProfilePage() {
  const params = useParams();
  const id = String(params.id);

  const goBack = useGoBack("/admin/users");
  const { data: session } = useSession();
  const roleCode = (session?.user as { roleCode?: string } | undefined)?.roleCode;
  const isAdmin = roleCode === "ADMIN";

  const { data, error, isLoading } = useSWR<{ data: FullEmployeeProfileDto | null }>(
    `/api/users/${id}/with-profile`
  );

  if (error) {
    return (
      <Page>
        <PageHeader back={goBack} title="编辑员工档案" />
        <ErrorBox title="加载失败">{(error as Error).message}</ErrorBox>
      </Page>
    );
  }
  if (isLoading || !data) {
    return (
      <Page>
        <PageHeader back={goBack} title="编辑员工档案" />
        <DetailPageSkeleton />
      </Page>
    );
  }
  if (!isAdmin) {
    return (
      <Page>
        <PageHeader back={goBack} title="编辑员工档案" />
        <ErrorBox title="无权限">仅管理员可编辑员工档案，请联系系统管理员</ErrorBox>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        back={goBack}
        title="编辑员工档案"
        subtitle="5 步填写：基础信息 / 岗位合同 / 敏感信息 / 履历 / 证书与附件；每步可单独保存"
      />
      <ProfileWizard userId={id} initial={data.data} isAdmin={isAdmin} />
    </Page>
  );
}
