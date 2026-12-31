"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import {
  App as AntdApp,
  Button,
  Input,
  Modal,
  Pagination,
  Progress,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  type TableProps
} from "antd";
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  PushpinOutlined,
  ReloadOutlined,
  SearchOutlined,
  TeamOutlined
} from "@ant-design/icons";
import {
  ProForm,
  ProFormText,
  ProFormTextArea,
  ProFormSelect,
  ProFormDateRangePicker,
  ProFormSwitch
} from "@ant-design/pro-components";
import { FormSection } from "@/components/form";
import { EmptyState } from "@/components/ui/empty-state";
import { DateTimeCell } from "@/components/ui/table-cells";
import { ROLE_LABEL } from "@/lib/shared/status";
import { formatDate, formatDateTime } from "@/lib/shared/format";
import { useT } from "@/lib/shared/i18n";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { applyApiFormError } from "@/lib/client/form-error";
import {
  deleteAnnouncementApi,
  fetchAnnouncementReads,
  fetchAnnouncementsPage,
  ApiRequestError,
  saveAnnouncementApi
} from "@/lib/client/message-api";
import type { Permission } from "@/lib/shared/permissions";
import type { AnnouncementItem, AnnouncementReader, AnnouncementReads } from "@/lib/types/announcement";
import {
  announcementFormValues,
  buildAnnouncementPayload,
  getAnnouncementCapabilities,
  normalizeAnnouncementApiError,
  type AnnouncementFormValues
} from "./announcement-model";
import styles from "./announcement-tab.module.css";

const { Text, Paragraph } = Typography;
const PAGE_SIZE = 10;

const TARGET_ROLE_OPTIONS = Object.entries(ROLE_LABEL).map(([value, label]) => ({
  value,
  label
}));

export function AnnouncementTab() {
  const t = useT();
  const { message, modal } = AntdApp.useApp();
  const { isMobile, isPhone } = useResponsive();
  const { data: session } = useSession();
  const sessionUser = session?.user as
    | { id?: string; roleCode?: string; permissions?: Permission[] }
    | undefined;
  const actor = {
    userId: sessionUser?.id,
    roleCode: sessionUser?.roleCode,
    permissions: sessionUser?.permissions
  };
  const baseCaps = getAnnouncementCapabilities(actor);

  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");

  const listSwr = useSWR(
    ["/api/announcements", page, PAGE_SIZE, keyword] as const,
    ([, p, ps, kw]) => fetchAnnouncementsPage({ page: p, pageSize: ps, keyword: kw }),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false
    }
  );
  const list = listSwr.data?.list ?? [];
  const total = listSwr.data?.total ?? 0;

  useEffect(() => {
    const id = setTimeout(() => setKeyword(searchInput.trim()), 300);
    return () => clearTimeout(id);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [keyword]);

  useEffect(() => {
    if (listSwr.isLoading || listSwr.error || total <= 0) return;
    const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > maxPage) setPage(maxPage);
  }, [listSwr.isLoading, listSwr.error, page, total]);

  const [form] = ProForm.useForm();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<AnnouncementItem | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [readsOpen, setReadsOpen] = useState(false);
  const [readsTarget, setReadsTarget] = useState<AnnouncementItem | null>(null);
  const readsSwr = useSWR<AnnouncementReads, Error, readonly [string, string] | null>(
    readsOpen && readsTarget ? (["announcement:reads", readsTarget.id] as const) : null,
    ([, id]) => fetchAnnouncementReads(id),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const initialValues = useMemo(() => announcementFormValues(editingItem), [editingItem]);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setEditingItem(null);
  }, []);

  const openCreate = () => {
    setEditingItem(null);
    setModalOpen(true);
  };

  const openEdit = (a: AnnouncementItem) => {
    setEditingItem(a);
    setModalOpen(true);
  };

  const handleDelete = (a: AnnouncementItem) => {
    modal.confirm({
      title: t("announcements.deleteConfirm.title"),
      content: t("announcements.deleteConfirm.content", { title: a.title }),
      okText: t("announcements.delete"),
      okType: "danger",
      cancelText: t("announcements.cancel"),
      okButtonProps: { "aria-label": t("announcements.delete") },
      cancelButtonProps: { "aria-label": t("announcements.cancel") },
      onOk: async () => {
        try {
          await deleteAnnouncementApi(a.id);
          message.success(t("announcements.toast.deleted"));
          const maxPage = Math.max(1, Math.ceil(Math.max(0, total - 1) / PAGE_SIZE));
          if (page > maxPage) setPage(maxPage);
          else await listSwr.mutate();
          return true;
        } catch (error) {
          message.error(error instanceof Error ? error.message : t("announcements.toast.actionFailed"));
          return false;
        }
      }
    });
  };

  const onFinish = async (values: Record<string, unknown>): Promise<boolean> => {
    setSubmitting(true);
    try {
      const payload = buildAnnouncementPayload(values as AnnouncementFormValues);
      await saveAnnouncementApi(payload, editingItem?.id);
      message.success(
        editingItem ? t("announcements.toast.saved") : t("announcements.toast.published")
      );
      closeModal();
      if (!editingItem && page !== 1) setPage(1);
      else await listSwr.mutate();
      return true;
    } catch (error) {
      if (error instanceof ApiRequestError || !(error instanceof Error)) {
        applyApiFormError(
          form,
          normalizeAnnouncementApiError(error),
          (text) => message.error(text),
          t("announcements.toast.actionFailed")
        );
      } else {
        message.error(error.message);
      }
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  const readsColumns = useMemo<TableProps<AnnouncementReader>["columns"]>(
    () => [
      {
        title: t("announcements.reads.column.name"),
        dataIndex: "name",
        width: 100,
        ellipsis: true
      },
      {
        title: t("announcements.reads.column.employeeNo"),
        dataIndex: "employeeNo",
        width: 88,
        ellipsis: true
      },
      {
        title: t("announcements.reads.column.readAt"),
        dataIndex: "readAt",
        render: (v: string) => (
          <time className={styles.readTime} dateTime={v}>
            {formatDateTime(v)}
          </time>
        )
      }
    ],
    [t]
  );

  const readsData = readsSwr.data;
  const readsPercent =
    readsData && readsData.total > 0
      ? Math.min(100, Math.round((readsData.readCount * 100) / readsData.total))
      : 0;

  return (
    <div>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            aria-label={t("announcements.toolbar.searchPlaceholder")}
            placeholder={t("announcements.toolbar.searchPlaceholder")}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>
        <Space size={8}>
          <Tooltip title={t("messages.action.refresh")}>
            <Button
              icon={<ReloadOutlined spin={listSwr.isValidating && !listSwr.isLoading} />}
              aria-label={t("messages.action.refresh")}
              onClick={() => void listSwr.mutate()}
            />
          </Tooltip>
          {baseCaps.canCreate ? (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              aria-label={t("announcements.create")}
              onClick={openCreate}
            >
              {t("announcements.create")}
            </Button>
          ) : null}
        </Space>
      </div>

      {listSwr.isLoading && list.length === 0 ? (
        <div className={styles.cardList} aria-busy="true">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className={styles.card}>
              <Skeleton active title={{ width: "40%" }} paragraph={{ rows: 2 }} />
            </div>
          ))}
        </div>
      ) : null}

      {listSwr.error && list.length === 0 && !listSwr.isLoading ? (
        <EmptyState
          error={{ message: listSwr.error.message, onRetry: () => void listSwr.mutate() }}
          title={t("announcements.error.load")}
          height={240}
        />
      ) : null}

      {!listSwr.isLoading && !listSwr.error && list.length === 0 ? (
        <div className={styles.card}>
          <EmptyState empty title={t("announcements.empty")} height={200} />
        </div>
      ) : null}

      {list.length > 0 ? (
        <div className={styles.cardList}>
          {list.map((a) => {
            const caps = getAnnouncementCapabilities(actor, a);
            const hasActions = caps.canViewReads || caps.canEdit || caps.canDelete;
            return (
              <article key={a.id} className={`${styles.card} ${a.pinned ? styles.pinnedCard : ""}`}>
                <div className={styles.cardMetaRow}>
                  <div className={styles.tags}>
                    {a.pinned ? (
                      <Tag color="warning" icon={<PushpinOutlined aria-hidden="true" />}>
                        {t("announcements.tag.pinned")}
                      </Tag>
                    ) : null}
                    {a.targetRoles.length === 0 ? (
                      <Tag>{t("announcements.recipients.all")}</Tag>
                    ) : (
                      a.targetRoles.map((r) => <Tag key={r}>{ROLE_LABEL[r] ?? r}</Tag>)
                    )}
                  </div>
                  <span className={styles.publishTime}>
                    {t("announcements.detail.publishAt")}：<DateTimeCell value={a.publishAt} />
                  </span>
                </div>

                <div className={`${styles.titleLine} ${!a.readAt ? styles.titleUnread : ""}`}>
                  {!a.readAt ? (
                    <span className={styles.unreadDot} role="img" aria-label={t("announcements.tag.unread")} title={t("announcements.tag.unread")} />
                  ) : null}
                  <Link href={`/announcements/${a.id}`} className={styles.titleLink}>
                    {a.title}
                  </Link>
                </div>

                <Paragraph
                  type="secondary"
                  className={styles.preview}
                  ellipsis={{ rows: 2, expandable: false }}
                >
                  {a.content}
                </Paragraph>

                {a.effectiveFrom || a.effectiveTo ? (
                  <div className={styles.effectiveLine}>
                    <span>{t("announcements.column.effectivePeriod")}：</span>
                    <span>
                      {a.effectiveFrom ? formatDate(a.effectiveFrom) : "—"} ~{" "}
                      {a.effectiveTo
                        ? formatDate(a.effectiveTo)
                        : t("announcements.effectivePeriod.forever")}
                    </span>
                  </div>
                ) : null}

                {hasActions ? (
                  <div className={styles.cardActions}>
                    <Space size={4} wrap>
                      {caps.canViewReads ? (
                        <Button
                          type="link"
                          size="small"
                          icon={<TeamOutlined />}
                          aria-label={t("announcements.reads.view", { read: a.readCount, total: a.readTotal })}
                          onClick={() => {
                            setReadsTarget(a);
                            setReadsOpen(true);
                          }}
                        >
                          {t("announcements.reads.view", { read: a.readCount, total: a.readTotal })}
                        </Button>
                      ) : null}
                      {caps.canEdit ? (
                        <Button
                          type="link"
                          size="small"
                          icon={<EditOutlined />}
                          aria-label={t("announcements.edit")}
                          onClick={() => openEdit(a)}
                        >
                          {t("announcements.edit")}
                        </Button>
                      ) : null}
                      {caps.canDelete ? (
                        <Button
                          type="link"
                          size="small"
                          danger
                          icon={<DeleteOutlined />}
                          aria-label={t("announcements.delete")}
                          onClick={() => handleDelete(a)}
                        >
                          {t("announcements.delete")}
                        </Button>
                      ) : null}
                    </Space>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}

      {total > PAGE_SIZE ? (
        <div className={styles.paginationBar}>
          <Pagination
            current={page}
            pageSize={PAGE_SIZE}
            total={total}
            size={isMobile ? "small" : "middle"}
            simple={isPhone}
            showSizeChanger={false}
            showTotal={isMobile ? undefined : (n) => t("announcements.total", { n })}
            onChange={(nextPage) => setPage(nextPage)}
          />
        </div>
      ) : null}

      <Modal
        title={editingItem ? t("announcements.edit") : t("announcements.create")}
        open={modalOpen}
        onCancel={closeModal}
        destroyOnHidden
        width={680}
        style={{ maxWidth: "calc(100vw - 24px)" }}
        styles={{ body: { maxHeight: "calc(100vh - 220px)", overflowY: "auto" } }}
        footer={
          <Space>
            <Button
              onClick={closeModal}
              disabled={submitting}
              aria-label={t("announcements.cancel")}
            >
              {t("announcements.cancel")}
            </Button>
            <Button
              type="primary"
              loading={submitting}
              aria-label={editingItem ? t("announcements.save") : t("announcements.publish")}
              onClick={() => form.submit()}
            >
              {editingItem ? t("announcements.save") : t("announcements.publish")}
            </Button>
          </Space>
        }
      >
        <ProForm
          key={editingItem?.id ?? "create"}
          form={form}
          layout="vertical"
          submitter={false}
          preserve={false}
          initialValues={initialValues}
          onFinish={onFinish}
        >
          <FormSection title={t("announcements.section.content")} gap={16}>
            <ProFormText
              name="title"
              label={t("announcements.field.title")}
              placeholder={t("announcements.field.title.placeholder")}
              rules={[
                { required: true, whitespace: true, message: t("announcements.validation.titleRequired") },
                { min: 2, max: 200, message: t("announcements.validation.titleLength") }
              ]}
              fieldProps={{ maxLength: 200, showCount: true }}
            />
            <ProFormTextArea
              name="content"
              label={t("announcements.field.content")}
              placeholder={t("announcements.field.content.placeholder")}
              rules={[
                { required: true, whitespace: true, message: t("announcements.validation.contentRequired") },
                { max: 10000, message: t("announcements.validation.contentMax") }
              ]}
              fieldProps={{ rows: 6, maxLength: 10000, showCount: true }}
            />
          </FormSection>

          <FormSection
            title={t("announcements.section.options")}
            description={t("announcements.hint")}
            gap={0}
          >
            <ProFormSwitch
              name="pinned"
              label={t("announcements.field.pinned")}
              tooltip={t("announcements.field.pinned.tooltip")}
            />
            <ProFormSelect
              name="targetRoles"
              label={t("announcements.field.targetRoles")}
              placeholder={t("announcements.field.targetRoles.placeholder")}
              options={TARGET_ROLE_OPTIONS}
              mode="multiple"
              fieldProps={{ allowClear: true, maxTagCount: "responsive" }}
            />
            <ProFormDateRangePicker
              name="effectiveRange"
              label={t("announcements.field.effectiveRange")}
              fieldProps={{
                style: { width: "100%" },
                placeholder: [
                  t("announcements.field.effectiveRange.startPlaceholder"),
                  t("announcements.field.effectiveRange.endPlaceholder")
                ]
              }}
            />
          </FormSection>
        </ProForm>
      </Modal>

      <Modal
        title={`${t("announcements.reads.title")} · ${readsTarget?.title ?? ""}`}
        open={readsOpen}
        onCancel={() => setReadsOpen(false)}
        footer={null}
        width={640}
        style={{ maxWidth: "calc(100vw - 24px)" }}
        destroyOnHidden
      >
        {readsSwr.error && !readsData ? (
          <EmptyState
            error={{ message: readsSwr.error.message, onRetry: () => void readsSwr.mutate() }}
            title={t("announcements.error.reads")}
            height={180}
          />
        ) : (
          <>
            {readsData ? (
              <div className={styles.readsSummary}>
                <Text type="secondary" style={{ display: "block", marginBottom: 6, fontSize: 13 }}>
                  {t("announcements.reads.summary", {
                    total: readsData.total,
                    read: readsData.readCount,
                    unread: readsData.unreadCount
                  })}
                </Text>
                <Progress percent={readsPercent} size="small" showInfo={false} />
              </div>
            ) : null}
            <Table<AnnouncementReader>
              rowKey="userId"
              size="small"
              tableLayout="fixed"
              loading={readsSwr.isLoading}
              dataSource={readsData?.readers ?? []}
              pagination={{
                pageSize: 10,
                size: "small",
                hideOnSinglePage: true,
                showSizeChanger: false
              }}
              locale={{ emptyText: t("announcements.reads.empty") }}
              columns={readsColumns}
            />
          </>
        )}
      </Modal>
    </div>
  );
}
