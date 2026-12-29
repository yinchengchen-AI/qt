"use client";
import { useEffect, useState } from "react";
import {
  App as AntdApp,
  Alert,
  Button,
  Modal,
  Radio,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
  type UploadProps,
} from "antd";
import { DownloadOutlined, UploadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { downloadExcel } from "@/lib/client/excel-client";
import type {
  ImportMode,
  PreviewDictImportResult,
  PreviewImportRow,
} from "@/server/services/admin/dictionary-import";
import { buildImportCommitRows, validateImportFile } from "./dict-manage-helpers";

export type DictImportModalProps = {
  category: string;
  categoryLabel: string;
  open: boolean;
  onClose: () => void;
  onImported: () => void;
};

type BusyKind = "preview" | "commit" | "template" | null;
type UploadFileItem = NonNullable<UploadProps["fileList"]>[number];

const MODE_OPTIONS: Array<{ value: ImportMode; label: string }> = [
  { value: "createOnly", label: "仅新增（编码已存在时报错）" },
  { value: "upsertLabel", label: "新增并更新已有编码的名称" },
];

const PREVIEW_COLUMNS: ColumnsType<PreviewImportRow> = [
  { title: "行号", dataIndex: "rowNumber", width: 70 },
  {
    title: "编码",
    dataIndex: "code",
    width: 150,
    render: (v: string) => (
      <span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>{v}</span>
    ),
  },
  { title: "名称", dataIndex: "label", width: 160 },
  {
    title: "排序",
    dataIndex: "sort",
    width: 80,
    render: (v: number | undefined) => v ?? "—",
  },
  {
    title: "动作",
    dataIndex: "action",
    width: 90,
    render: (v: PreviewImportRow["action"]) => {
      if (v === "create") return <Tag color="blue">新增</Tag>;
      if (v === "update") return <Tag color="gold">更新</Tag>;
      return <Tag color="red">错误</Tag>;
    },
  },
  {
    title: "说明",
    key: "note",
    width: 200,
    render: (_, r) => {
      if (r.error) return <span style={{ color: "#cf1322" }}>{r.error}</span>;
      if (r.beforeLabel) return `原名称：${r.beforeLabel}`;
      return "—";
    },
  },
];

async function postImportJson<T>(url: string, body: FormData | Record<string, unknown>): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: isForm ? undefined : { "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  });
  const j = (await res.json().catch(() => null)) as {
    code?: number;
    message?: string;
    data?: unknown;
  } | null;
  if (!res.ok || !j || j.code !== 0) {
    throw new Error(j?.message || `请求失败 (${res.status})`);
  }
  return j.data as T;
}

export function DictImportModal({
  category,
  categoryLabel,
  open,
  onClose,
  onImported,
}: DictImportModalProps) {
  const { message } = AntdApp.useApp();
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ImportMode>("createOnly");
  const [preview, setPreview] = useState<PreviewDictImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyKind, setBusyKind] = useState<BusyKind>(null);

  // 外部关闭（非按钮取消路径）同样清空残留文件与预览
  useEffect(() => {
    if (!open) {
      setFile(null);
      setPreview(null);
      setMode("createOnly");
    }
  }, [open]);

  function resetLocalState() {
    setFile(null);
    setPreview(null);
    setMode("createOnly");
  }

  function handleCancel() {
    if (busy) return;
    resetLocalState();
    onClose();
  }

  async function handleDownloadTemplate() {
    if (busy) return;
    setBusy(true);
    setBusyKind("template");
    try {
      await downloadExcel(
        `/api/dictionaries/import-template?category=${encodeURIComponent(category)}`,
        `模板_${category}.xlsx`,
      );
    } catch (e) {
      message.error((e as Error).message || "模板下载失败");
    } finally {
      setBusy(false);
      setBusyKind(null);
    }
  }

  async function handlePreview() {
    if (!file || busy) return;
    setBusy(true);
    setBusyKind("preview");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("category", category);
      form.append("mode", mode);
      const data = await postImportJson<PreviewDictImportResult>(
        "/api/dictionaries/import/preview",
        form,
      );
      setPreview(data);
    } catch (e) {
      setPreview(null);
      message.error((e as Error).message || "解析预览失败");
    } finally {
      setBusy(false);
      setBusyKind(null);
    }
  }

  const canCommit = Boolean(
    preview &&
      preview.summary.errorCount === 0 &&
      preview.summary.createCount + preview.summary.updateCount > 0,
  );

  async function handleCommit() {
    if (!preview || !canCommit || busy) return;
    setBusy(true);
    setBusyKind("commit");
    try {
      const rows = buildImportCommitRows(preview.rows);
      const data = await postImportJson<{ created: number; updated: number }>(
        "/api/dictionaries/import/commit",
        { category, mode, rows },
      );
      message.success(`导入完成：新增 ${data.created} 条，更新 ${data.updated} 条`);
      onImported();
      resetLocalState();
      onClose();
    } catch (e) {
      message.error((e as Error).message || "导入失败");
    } finally {
      setBusy(false);
      setBusyKind(null);
    }
  }

  const fileList: UploadFileItem[] = file
    ? [{ uid: file.name, name: file.name, size: file.size, type: file.type, status: "done" }]
    : [];

  return (
    <Modal
      open={open}
      title={`导入字典 · ${categoryLabel}`}
      width={760}
      onCancel={handleCancel}
      footer={
        <Space>
          <Button onClick={handleCancel} disabled={busy}>
            取消
          </Button>
          <Button
            type="primary"
            disabled={!canCommit || busy}
            loading={busy && busyKind === "commit"}
            onClick={() => void handleCommit()}
          >
            确认导入
          </Button>
        </Space>
      }
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 12,
        }}
      >
        <Radio.Group
          value={mode}
          options={MODE_OPTIONS}
          disabled={busy}
          onChange={(e) => {
            setMode(e.target.value as ImportMode);
            setPreview(null);
          }}
        />
        <Button
          type="link"
          icon={<DownloadOutlined />}
          disabled={busy}
          loading={busy && busyKind === "template"}
          onClick={() => void handleDownloadTemplate()}
        >
          下载导入模板
        </Button>
      </div>

      <Space wrap style={{ marginBottom: 16 }}>
        <Upload
          accept=".xlsx"
          maxCount={1}
          fileList={fileList}
          beforeUpload={(f) => {
            const err = validateImportFile({ name: f.name, size: f.size });
            if (err) {
              message.error(err);
              return false;
            }
            setFile(f);
            setPreview(null);
            return false;
          }}
          onRemove={() => {
            setFile(null);
            setPreview(null);
          }}
          disabled={busy}
        >
          <Button icon={<UploadOutlined />} disabled={busy}>
            选择 .xlsx 文件
          </Button>
        </Upload>
        {file ? (
          <Button
            type="primary"
            ghost
            disabled={busy}
            loading={busy && busyKind === "preview"}
            onClick={() => void handlePreview()}
          >
            解析预览
          </Button>
        ) : null}
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          支持 .xlsx，文件不超过 2MB
        </Typography.Text>
      </Space>

      {preview ? (
        <div>
          <Space wrap size={8}>
            <Tag>共 {preview.summary.total}</Tag>
            <Tag color="green">新增 {preview.summary.createCount}</Tag>
            <Tag color="orange">更新 {preview.summary.updateCount}</Tag>
            <Tag color="red">错误 {preview.summary.errorCount}</Tag>
          </Space>
          {preview.summary.errorCount > 0 ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 12 }}
              title="存在校验错误，请修正文件后重新选择并解析预览"
            />
          ) : null}
          <Table<PreviewImportRow>
            size="small"
            rowKey="rowNumber"
            style={{ marginTop: 12 }}
            pagination={{ pageSize: 10, showSizeChanger: false, size: "small" }}
            scroll={{ x: 600 }}
            dataSource={preview.rows}
            columns={PREVIEW_COLUMNS}
          />
        </div>
      ) : null}
    </Modal>
  );
}
