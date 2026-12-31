import type { ApiErr, ApiOk } from "@/lib/types/api";
import type { ListMessagesResponse } from "@/lib/message/types";
import { normalizeMessageRow } from "@/lib/message/center";
import type {
  AnnouncementItem,
  AnnouncementListResponse,
  AnnouncementReads,
  AnnouncementSaveInput
} from "@/lib/types/announcement";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly errorCode?: string;
  readonly details?: unknown;

  constructor(message: string, status: number, errorCode?: string, details?: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    if (errorCode !== undefined) this.errorCode = errorCode;
    if (details !== undefined) this.details = details;
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body != null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(url, {
    ...init,
    headers,
    credentials: init.credentials ?? "include"
  });
  const text = await res.text();
  let body: ApiOk<T> | ApiErr | null = null;
  try {
    body = text ? (JSON.parse(text) as ApiOk<T> | ApiErr) : null;
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || !res.ok || body.code !== 0 || !("data" in body)) {
    const message =
      body && typeof body.message === "string" && body.message
        ? body.message
        : `请求失败（HTTP ${res.status}）`;
    throw new ApiRequestError(
      message,
      res.status,
      body && "errorCode" in body && typeof body.errorCode === "string" ? body.errorCode : undefined,
      body && "details" in body ? body.details : undefined
    );
  }
  return body.data;
}

export type FetchMessagesParams = {
  page?: number;
  pageSize?: number;
  unread?: boolean;
  /** 传 null/"" 表示 cursor 首页; 传字符串表示下一页游标; undefined 表示传统 page/pageSize 模式 */
  cursor?: string | null;
  signal?: AbortSignal;
};

export async function fetchMessagesPage(params: FetchMessagesParams = {}): Promise<ListMessagesResponse> {
  const qs = new URLSearchParams();
  const cursorMode = params.cursor !== undefined;
  if (cursorMode) {
    qs.set("cursor", params.cursor ?? "");
  } else if (params.page !== undefined) {
    qs.set("page", String(params.page));
  }
  if (params.pageSize !== undefined) qs.set("pageSize", String(params.pageSize));
  if (params.unread !== undefined) qs.set("unread", String(params.unread));
  const data = await requestJson<Partial<ListMessagesResponse>>(`/api/messages?${qs.toString()}`, {
    signal: params.signal
  });
  const list = Array.isArray(data.list)
    ? data.list
        .map((row) => normalizeMessageRow(row))
        .filter((row): row is NonNullable<typeof row> => row !== null)
    : [];
  const pageSize = typeof data.pageSize === "number" ? data.pageSize : (params.pageSize ?? 20);
  return {
    list,
    page: typeof data.page === "number" ? data.page : (params.page ?? 1),
    pageSize,
    nextCursor: typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : null,
    unreadCount: typeof data.unreadCount === "number" ? data.unreadCount : 0,
    ...(typeof data.total === "number" ? { total: data.total } : {})
  };
}

export async function markMessageReadApi(id: string): Promise<{ readAt: string | null }> {
  const data = await requestJson<{ readAt?: unknown }>(`/api/messages/${encodeURIComponent(id)}`, {
    method: "PATCH"
  });
  return { readAt: typeof data?.readAt === "string" ? data.readAt : null };
}

export async function markAllMessagesReadApi(): Promise<{ updated: number }> {
  const data = await requestJson<{ updated?: unknown }>("/api/messages/mark-all-read", {
    method: "POST",
    body: "{}"
  });
  return { updated: typeof data?.updated === "number" ? data.updated : 0 };
}

export async function fetchAnnouncementsPage(params: {
  page: number;
  pageSize: number;
  keyword?: string;
  signal?: AbortSignal;
}): Promise<AnnouncementListResponse> {
  const qs = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize)
  });
  const keyword = params.keyword?.trim();
  if (keyword) qs.set("keyword", keyword);
  const data = await requestJson<AnnouncementListResponse>(`/api/announcements?${qs.toString()}`, {
    signal: params.signal
  });
  return {
    list: Array.isArray(data.list) ? data.list : [],
    total: typeof data.total === "number" ? data.total : 0,
    page: typeof data.page === "number" ? data.page : params.page,
    pageSize: typeof data.pageSize === "number" ? data.pageSize : params.pageSize
  };
}

export async function saveAnnouncementApi(
  input: AnnouncementSaveInput,
  id?: string
): Promise<AnnouncementItem> {
  return requestJson<AnnouncementItem>(
    id ? `/api/announcements/${encodeURIComponent(id)}` : "/api/announcements",
    {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(input)
    }
  );
}

export async function deleteAnnouncementApi(id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/announcements/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
}

export async function fetchAnnouncementReads(
  id: string,
  signal?: AbortSignal
): Promise<AnnouncementReads> {
  return requestJson<AnnouncementReads>(
    `/api/announcements/${encodeURIComponent(id)}/reads`,
    { signal }
  );
}
