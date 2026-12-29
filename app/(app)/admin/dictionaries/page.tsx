"use client";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Spin, Tabs } from "antd";
import { useSession } from "next-auth/react";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { ErrorBox } from "@/components/ui/callout";
import { ConfigScopePanel } from "@/components/system/config-scope-panel";
import { DictManageTab } from "./_components/DictManageTab";
import { hasResourceAction } from "./_components/dict-manage-helpers";

const SUBTITLE = "维护业务可选字典项与查看系统枚举，在线调整提醒与留存参数";

function DictionariesTabsInner() {
  const sp = useSearchParams();
  const router = useRouter();
  const { data: session, status } = useSession();
  const perms = session?.user.permissions ?? [];
  const canRead = hasResourceAction(perms, "SYSTEM_CONFIG", "READ");
  const canWriteConfig = hasResourceAction(perms, "SYSTEM_CONFIG", "UPDATE");
  const tab = sp.get("tab") === "params" ? "params" : "dict";

  if (status === "loading" && !session) {
    return (
      <Page>
        <PageHeader title="字典与参数" subtitle={SUBTITLE} />
        <div style={{ padding: 48, textAlign: "center" }}>
          <Spin />
        </div>
      </Page>
    );
  }

  if (session && !canRead) {
    return (
      <Page>
        <PageHeader title="字典与参数" />
        <ErrorBox title="无权限访问">
          当前账号没有访问字典与参数的权限，请联系管理员授权
        </ErrorBox>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader title="字典与参数" subtitle={SUBTITLE} />
      <Tabs
        activeKey={tab}
        onChange={(k) => router.replace(`/admin/dictionaries?tab=${k}`)}
        items={[
          { key: "dict", label: "数据字典", children: <DictManageTab /> },
          {
            key: "params",
            label: "业务参数",
            children: <ConfigScopePanel scope="system" readOnly={!canWriteConfig} />,
          },
        ]}
      />
    </Page>
  );
}

export default function DictionariesPage() {
  return (
    <Suspense fallback={<div style={{ padding: 24 }}>加载中…</div>}>
      <DictionariesTabsInner />
    </Suspense>
  );
}
