import { notFound } from "next/navigation";
import Link from "next/link";
import { Button, Tag } from "antd";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { requireSession } from "@/server/auth/session";
import { getAnnouncement } from "@/server/services/message/announcement";
import { ROLE_LABEL } from "@/lib/shared/status";
import { formatDate, formatDateTime } from "@/lib/shared/format";
import { getT } from "@/lib/shared/i18n";
import { AnnouncementReadReporter } from "@/app/(app)/announcements/[id]/_components/announcement-read-reporter";

type Params = { id: string };

export default async function AnnouncementDetailPage({ params }: { params: Promise<Params> }) {
  const t = getT("zh-CN");
  const { id } = await params;
  const user = await requireSession();
  const a = await getAnnouncement(user, id).catch(() => null);
  if (!a) notFound();

  const fromText = a.effectiveFrom ? formatDate(a.effectiveFrom) : "—";
  const toText = a.effectiveTo ? formatDate(a.effectiveTo) : t("announcements.effectivePeriod.forever");

  return (
    <Page>
      <AnnouncementReadReporter id={a.id} />
      <PageHeader
        title={a.title}
        actions={
          <Link href="/messages?tab=announcements">
            <Button icon={<ArrowLeftOutlined />} aria-label={t("announcements.back")}>
              {t("announcements.back")}
            </Button>
          </Link>
        }
      />
      <article style={{ maxWidth: 800, minWidth: 0 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "8px 12px",
            marginBottom: 16
          }}
        >
          {a.pinned ? (
            <Tag color="warning" style={{ margin: 0 }}>
              {t("announcements.tag.pinned")}
            </Tag>
          ) : null}
          {a.targetRoles.length === 0 ? (
            <Tag style={{ margin: 0 }}>{t("announcements.recipients.all")}</Tag>
          ) : (
            a.targetRoles.map((r) => (
              <Tag key={r} style={{ margin: 0 }}>
                {ROLE_LABEL[r] ?? r}
              </Tag>
            ))
          )}
          <span style={{ color: "var(--ant-color-text-secondary, rgba(0, 0, 0, 0.65))", fontSize: 13 }}>
            {t("announcements.detail.publishAt")}：
            <time dateTime={a.publishAt.toISOString()}>{formatDateTime(a.publishAt)}</time>
          </span>
        </div>

        {a.effectiveFrom || a.effectiveTo ? (
          <p style={{ color: "var(--ant-color-text-secondary, rgba(0, 0, 0, 0.65))", fontSize: 13, margin: "0 0 16px" }}>
            {t("announcements.column.effectivePeriod")}：{fromText} ~ {toText}
          </p>
        ) : null}

        <p
          style={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            wordBreak: "break-word",
            fontSize: 15,
            lineHeight: 1.8,
            margin: 0,
            color: "var(--ant-color-text, rgba(0, 0, 0, 0.88))"
          }}
        >
          {a.content}
        </p>
      </article>
    </Page>
  );
}
