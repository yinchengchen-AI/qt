"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import useSWR, { mutate } from "swr";
import {
  App as AntdApp,
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Pagination,
  Progress,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  theme
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { BarChartOutlined, CheckOutlined } from "@ant-design/icons";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { useResponsive } from "@/lib/client/use-breakpoint";
import { useT } from "@/lib/shared/i18n";
import { formatDateTime } from "@/lib/shared/format";
import { isSameReleaseVersion } from "@/lib/shared/release-version";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "v2.0";
const LATEST_KEY = "/api/app-releases/latest";
const PAGE_SIZE = 20;
const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";

const { Text, Paragraph } = Typography;

type AppRelease = {
  id: string;
  version: string;
  title: string;
  summary: string;
  content: string;
  important: boolean;
  publishedAt: string;
  source?: string;
  gitFrom?: string | null;
  gitTo?: string | null;
  gitCommitCount?: number | null;
};

type LatestResponse = {
  code: number;
  message?: string;
  data?: {
    release?: AppRelease | null;
    totalPublished?: number;
    totalRead?: number;
  };
};

type ListResponse = {
  code: number;
  message?: string;
  data?: {
    list: AppRelease[];
    total: number;
    page: number;
    pageSize: number;
  };
};

type ReaderRow = { id: string; name: string; employeeNo: string; readAt: string };
type NonReaderRow = { id: string; name: string; employeeNo: string; roleName: string };

type ReadStats = {
  totalUsers: number;
  readCount: number;
  unreadCount: number;
  readRate: number;
  readers: ReaderRow[];
  nonReaders: NonReaderRow[];
};

// 与 dashboard-shell.tsx 保持一致：缓存完整 { code, data } 响应体，共享同一 SWR key。
const fetchLatest = async (url: string): Promise<LatestResponse> => {
  const r = await fetch(url, { credentials: "include" });
  return r.json();
};

const mutateLatest = () => mutate(LATEST_KEY);

const nonReaderColumns: ColumnsType<NonReaderRow> = [
  { title: "姓名", dataIndex: "name", key: "name" },
  { title: "工号", dataIndex: "employeeNo", key: "employeeNo" },
  { title: "角色", dataIndex: "roleName", key: "roleName" }
];

const readerColumns: ColumnsType<ReaderRow> = [
  { title: "姓名", dataIndex: "name", key: "name" },
  { title: "工号", dataIndex: "employeeNo", key: "employeeNo" },
  {
    title: "阅读时间",
    dataIndex: "readAt",
    key: "readAt",
    render: (v: string) => formatDateTime(v)
  }
];

function formatSourceText(r: AppRelease): string {
  if (r.source !== "GIT_COMMITS") return "历史记录";
  const parts: string[] = ["自动同步自代码提交"];
  if (typeof r.gitCommitCount === "number" && r.gitCommitCount > 0) {
    parts.push(`${r.gitCommitCount} 个提交`);
  }
  const from = r.gitFrom?.slice(0, 7);
  const to = r.gitTo?.slice(0, 7);
  if (from && to) parts.push(from === to ? to : `${from}..${to}`);
  else if (to) parts.push(to);
  return parts.join(" · ");
}

export default function ReleasesPage() {
  const t = useT();
  const { message } = AntdApp.useApp();
  const { token } = theme.useToken();
  const { isMobile } = useResponsive();
  const { data: session } = useSession();

  const permissions = session?.user?.permissions;
  const canReadReleases =
    !permissions ||
    permissions.some(
      (p) => p.resource === RESOURCE.APP_RELEASE && p.actions.includes(ACTION.READ)
    );
  const canViewStats = Boolean(
    permissions?.some(
      (p) => p.resource === RESOURCE.APP_RELEASE && p.actions.includes(ACTION.UPDATE)
    )
  );

  const { data: latestRes } = useSWR<LatestResponse>(
    canReadReleases ? LATEST_KEY : null,
    fetchLatest
  );
  const unreadCount =
    latestRes?.code === 0 && latestRes.data
      ? Math.max(0, (latestRes.data.totalPublished ?? 0) - (latestRes.data.totalRead ?? 0))
      : 0;

  const [list, setList] = useState<AppRelease[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(PAGE_SIZE);
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [importantOnly, setImportantOnly] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [markingAll, setMarkingAll] = useState(false);
  // 本会话已成功标读的 id 集合：防并发重复 POST，接口失败时移除允许下次重试
  const readIdsRef = useRef<Set<string>>(new Set());
  const listReqRef = useRef(0);

  const [statsTarget, setStatsTarget] = useState<AppRelease | null>(null);
  const [stats, setStats] = useState<ReadStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [statsReloadKey, setStatsReloadKey] = useState(0);
  const statsTargetId = statsTarget?.id;

  const load = useCallback(
    async (targetPage: number, kw: string, onlyImportant: boolean) => {
      const reqId = ++listReqRef.current;
      setLoading(true);
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(pageSize),
          importantOnly: String(onlyImportant)
        });
        const trimmed = kw.trim();
        if (trimmed) params.set("keyword", trimmed);
        const r = await fetch(`/api/app-releases?${params.toString()}`, {
          credentials: "include"
        });
        const j = (await r.json()) as ListResponse;
        if (reqId !== listReqRef.current) return;
        if (j.code === 0 && j.data) {
          setList(j.data.list);
          setTotal(j.data.total);
          setPage(j.data.page ?? targetPage);
        } else {
          message.error(j.message || "加载更新日志失败");
        }
      } catch (e) {
        if (reqId === listReqRef.current) {
          message.error((e as Error).message || "加载更新日志失败");
        }
      } finally {
        if (reqId === listReqRef.current) {
          setLoading(false);
        }
      }
    },
    [message, pageSize]
  );

  useEffect(() => {
    void load(1, "", false);
  }, [load]);

  useEffect(() => {
    if (!statsTargetId) {
      setStats(null);
      setStatsError(null);
      setStatsLoading(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      setStatsLoading(true);
      setStatsError(null);
      try {
        const r = await fetch(`/api/app-releases/${statsTargetId}/read-stats`, {
          credentials: "include"
        });
        const j = await r.json();
        if (cancelled) return;
        if (j.code === 0 && j.data) {
          setStats(j.data as ReadStats);
        } else {
          setStats(null);
          setStatsError(j.message || "加载阅读统计失败");
        }
      } catch (e) {
        if (!cancelled) {
          setStats(null);
          setStatsError((e as Error).message || "加载阅读统计失败");
        }
      } finally {
        if (!cancelled) setStatsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [statsTargetId, statsReloadKey]);

  const applySearch = (raw?: string) => {
    const kw = (raw ?? keywordInput).trim();
    setKeywordInput(kw);
    setKeyword(kw);
    void load(1, kw, importantOnly);
  };

  const onImportantOnlyChange = (checked: boolean) => {
    setImportantOnly(checked);
    void load(1, keyword, checked);
  };

  const toggle = (r: AppRelease) => {
    const isOpen = expanded.has(r.id);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(r.id)) next.delete(r.id);
      else next.add(r.id);
      return next;
    });

    // 展开即视为阅读该条：本会话未标读过才请求，后端 upsert 幂等
    if (!isOpen && !readIdsRef.current.has(r.id)) {
      readIdsRef.current.add(r.id);
      void (async () => {
        try {
          const res = await fetch(`/api/app-releases/${r.id}/read`, {
            method: "POST",
            credentials: "include"
          });
          const j = await res.json();
          if (j.code === 0) {
            await mutateLatest();
          } else {
            readIdsRef.current.delete(r.id);
          }
        } catch {
          readIdsRef.current.delete(r.id);
        }
      })();
    }
  };

  const markAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      const r = await fetch("/api/app-releases/read-all", {
        method: "POST",
        credentials: "include"
      });
      const j = await r.json();
      if (j.code === 0) {
        message.success("已全部标为已读");
        for (const item of list) readIdsRef.current.add(item.id);
        await Promise.all([mutateLatest(), mutate("/api/app-releases")]);
      } else {
        message.error(j.message || "全部标为已读失败");
      }
    } catch (e) {
      message.error((e as Error).message || "全部标为已读失败");
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title={t("releases.history.title")}
        subtitle={t("releases.history.subtitle")}
      />

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
          marginBottom: 16
        }}
      >
        <Space wrap size={16}>
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 13 }}>
              当前版本
            </Text>
            <Tag color="blue" style={{ margin: 0, fontFamily: MONO_FONT }}>
              {APP_VERSION}
            </Tag>
          </Space>
          <Space size={8}>
            <Switch
              size="small"
              checked={importantOnly}
              onChange={onImportantOnlyChange}
            />
            <Text style={{ fontSize: 13 }}>仅看重要更新</Text>
          </Space>
        </Space>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            width: isMobile ? "100%" : undefined
          }}
        >
          <Input.Search
            allowClear
            placeholder="搜索版本、标题或摘要"
            value={keywordInput}
            onChange={(e) => {
              const v = e.target.value;
              setKeywordInput(v);
              if (e.type === "click" && !v.trim()) applySearch("");
            }}
            onSearch={(v) => applySearch(v)}
            enterButton="搜索"
            style={{
              width: isMobile ? "100%" : 280,
              maxWidth: "100%",
              flex: isMobile ? "1 1 100%" : undefined
            }}
          />
          <Button
            icon={<CheckOutlined />}
            loading={markingAll}
            disabled={unreadCount === 0 || markingAll}
            onClick={() => void markAllRead()}
          >
            全部标为已读
          </Button>
        </div>
      </div>

      {unreadCount > 0 ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={`你有 ${unreadCount} 条未读更新，展开详情将自动标记为已读`}
        />
      ) : null}

      <Spin spinning={loading}>
        <div style={{ minHeight: loading && list.length === 0 ? 200 : undefined }}>
          {!loading && list.length === 0 ? (
            <Empty
              description={t("releases.history.empty")}
              style={{ padding: "48px 0" }}
            />
          ) : (
            <Space direction="vertical" size={12} style={{ width: "100%" }}>
              {list.map((r) => {
                const isOpen = expanded.has(r.id);
                return (
                  <div
                    key={r.id}
                    style={{
                      background: "var(--ant-color-bg-container, #fff)",
                      border: r.important
                        ? "1px solid var(--ant-color-error-border, #ffccc7)"
                        : "1px solid var(--ant-color-border-secondary, #f0f0f0)",
                      borderRadius: 8,
                      padding: isMobile ? "12px" : "14px 18px"
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                        marginBottom: 6
                      }}
                    >
                      <Space wrap size={8}>
                        {r.important ? (
                          <Tag color="red" style={{ margin: 0 }}>
                            {t("releases.tag.important")}
                          </Tag>
                        ) : null}
                        <Tag
                          color="blue"
                          style={{ margin: 0, fontFamily: MONO_FONT }}
                        >
                          {r.version}
                        </Tag>
                        {isSameReleaseVersion(APP_VERSION, r.version) ? (
                          <Tag color="green" style={{ margin: 0 }}>
                            当前版本
                          </Tag>
                        ) : null}
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {formatDateTime(r.publishedAt)}
                        </Text>
                      </Space>
                      {canViewStats ? (
                        <Button
                          type="text"
                          size="small"
                          icon={<BarChartOutlined />}
                          onClick={() => setStatsTarget(r)}
                        >
                          阅读统计
                        </Button>
                      ) : null}
                    </div>

                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: r.important ? 600 : 500,
                        lineHeight: 1.4,
                        marginBottom: 4,
                        wordBreak: "break-word",
                        color: "var(--ant-color-text, rgba(0,0,0,0.88))"
                      }}
                    >
                      {r.title}
                    </div>

                    <Paragraph
                      type="secondary"
                      style={{ marginBottom: 8, fontSize: 13 }}
                      ellipsis={{ rows: 2, expandable: false }}
                    >
                      {r.summary}
                    </Paragraph>

                    {isOpen ? (
                      <div style={{ marginTop: 8 }}>
                        <Paragraph
                          style={{
                            marginBottom: 8,
                            fontSize: 13,
                            lineHeight: 1.8,
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word"
                          }}
                        >
                          {r.content}
                        </Paragraph>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {formatSourceText(r)}
                        </Text>
                      </div>
                    ) : null}

                    <div style={{ marginTop: 4 }}>
                      <Button
                        type="link"
                        size="small"
                        style={{ paddingLeft: 0 }}
                        onClick={() => toggle(r)}
                      >
                        {isOpen
                          ? t("releases.history.collapse")
                          : t("releases.history.expand")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </Space>
          )}
        </div>
      </Spin>

      {total > pageSize ? (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
          <Pagination
            current={page}
            pageSize={pageSize}
            total={total}
            onChange={(p) => void load(p, keyword, importantOnly)}
            hideOnSinglePage
            showSizeChanger={false}
            size={isMobile ? "small" : "medium"}
          />
        </div>
      ) : null}

      <Drawer
        open={Boolean(statsTarget)}
        onClose={() => setStatsTarget(null)}
        title={statsTarget ? `阅读统计 · ${statsTarget.version}` : "阅读统计"}
        width={isMobile ? "100%" : 560}
        destroyOnHidden
      >
        <Spin spinning={statsLoading}>
          <div style={{ minHeight: 200 }}>
            {statsError ? (
              <Alert
                type="error"
                showIcon
                message={statsError}
                action={
                  <Button
                    size="small"
                    onClick={() => setStatsReloadKey((k) => k + 1)}
                  >
                    重试
                  </Button>
                }
              />
            ) : stats ? (
              <>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: isMobile
                      ? "repeat(2, minmax(0, 1fr))"
                      : "repeat(4, minmax(0, 1fr))",
                    gap: 16
                  }}
                >
                  <Statistic title="应读人数" value={stats.totalUsers} />
                  <Statistic
                    title="已读"
                    value={stats.readCount}
                    valueStyle={{ color: token.colorSuccess }}
                  />
                  <Statistic
                    title="未读"
                    value={stats.unreadCount}
                    valueStyle={{ color: token.colorError }}
                  />
                  <Statistic
                    title="已读率"
                    value={stats.readRate}
                    suffix="%"
                  />
                </div>
                <Progress
                  percent={stats.readRate}
                  size="small"
                  style={{ marginTop: 16, marginBottom: 20 }}
                />
                <Tabs
                  items={[
                    {
                      key: "unread",
                      label: `未读名单 (${stats.unreadCount})`,
                      children: (
                        <Table<NonReaderRow>
                          size="small"
                          rowKey="id"
                          columns={nonReaderColumns}
                          dataSource={stats.nonReaders}
                          pagination={{ pageSize: 20 }}
                          scroll={{ x: "max-content" }}
                        />
                      )
                    },
                    {
                      key: "read",
                      label: `已读名单 (${stats.readCount})`,
                      children: (
                        <Table<ReaderRow>
                          size="small"
                          rowKey="id"
                          columns={readerColumns}
                          dataSource={stats.readers}
                          pagination={{ pageSize: 20 }}
                          scroll={{ x: "max-content" }}
                        />
                      )
                    }
                  ]}
                />
              </>
            ) : null}
          </div>
        </Spin>
      </Drawer>
    </Page>
  );
}
