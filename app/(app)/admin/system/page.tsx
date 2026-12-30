import { Suspense } from "react";
import { getSessionUser } from "@/server/auth/session";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { ErrorBox } from "@/components/ui/callout";
import { SystemOverviewClient } from "./_components/SystemOverviewClient";

export default async function SystemOverviewPage() {
  const user = await getSessionUser();
  const canRead = user?.permissions.some(
    (p) => p.resource === RESOURCE.SYSTEM_OPS && p.actions.includes(ACTION.READ)
  );
  if (!canRead) {
    return (
      <Page>
        <ErrorBox title="无权限">当前账号没有查看系统概览的权限，请联系管理员授权</ErrorBox>
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title="系统概览" subtitle="应用健康、备份状态与定时任务运行情况" />
      <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}>
        <SystemOverviewClient />
      </Suspense>
    </Page>
  );
}
