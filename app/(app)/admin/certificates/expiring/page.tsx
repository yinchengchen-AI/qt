"use client";
import { ProCard, ProTable, type ProColumns } from "@ant-design/pro-components";
import { Tag } from "antd";
import { useRouter } from "next/navigation";
import { useGoBack } from "@/lib/client/navigation";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { useSession } from "next-auth/react";
import { ErrorBox } from "@/components/ui/callout";
import { formatDate } from "@/lib/shared/format";

type Row = {
  certificateId: string;
  userId: string;
  employeeNo: string;
  name: string;
  certName: string;
  expiryDate: string;
  daysLeft: number;
};

export default function ExpiringCertificatesPage() {
  const router = useRouter();
  const goBack = useGoBack("/admin/certificates");
  const { isMobile } = useResponsive();
  const { data: session } = useSession();
  const roleCode = (session?.user as { roleCode?: string } | undefined)?.roleCode;
  const isAdmin = roleCode === "ADMIN";

  if (!isAdmin && roleCode !== "OPS") {
    return (
      <Page>
        <PageHeader back={goBack} title="到期证书" />
        <ErrorBox title="无权限">仅管理员与运营可查看到期证书，请联系系统管理员</ErrorBox>
      </Page>
    );
  }

  const columns: ProColumns<Row>[] = [
    { title: "工号", dataIndex: "employeeNo", width: 100 },
    { title: "姓名", dataIndex: "name", width: 100 },
    { title: "证书名", dataIndex: "certName", width: 200 },
    { title: "到期日", dataIndex: "expiryDate", width: 140, render: (_, r) => formatDate(r.expiryDate) },
    {
      title: "剩余天数",
      dataIndex: "daysLeft",
      width: 120,
      render: (_, r) => {
        if (r.daysLeft < 0) return <Tag color="red">已过期 {Math.abs(r.daysLeft)} 天</Tag>;
        if (r.daysLeft <= 7) return <Tag color="red">{r.daysLeft} 天</Tag>;
        if (r.daysLeft <= 30) return <Tag color="orange">{r.daysLeft} 天</Tag>;
        return <Tag color="default">{r.daysLeft} 天</Tag>;
      }
    },
    {
      title: "操作",
      valueType: "option",
      width: 100,
      render: (_, r) => [
        <a key="view" onClick={() => router.push(`/admin/users/${r.userId}#certs`)}>查看档案</a>
      ]
    }
  ];

  return (
    <Page>
      <PageHeader
        back={goBack}
        title="到期证书"
        subtitle="60 天内到期或已过期的证书（未到期的证书不在此列表）"
      />
      <ProCard>
        <ProTable<Row>
          rowKey="certificateId"
          columns={columns}
          search={false}
          scroll={{ x: "max-content" }}
          sticky={isMobile}
          request={async () => {
            const r = await fetch("/api/certificates/expiring?days=60", { credentials: "include" });
            const j = await r.json();
            // 接口返回 ok({ data: T[] }), 内层 data 才是真正的列表;
            // 直接拿 j.data 会拿到 { data: [...] } 对象, ProTable 内部
            // useEditableArray 会按数组遍历 → 报 records?.forEach is not a function
            const list = j.data?.data ?? [];
            return { data: list, success: j.code === 0, total: list.length };
          }}
          pagination={{ defaultPageSize: 20, showSizeChanger: !isMobile, size: isMobile ? "small" : undefined }}
        />
      </ProCard>
    </Page>
  );
}
