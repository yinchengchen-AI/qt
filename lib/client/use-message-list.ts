"use client";

import { useCallback, useEffect, useMemo } from "react";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import { fetchMessagesPage } from "@/lib/client/message-api";
import {
  applyMessageReadToPage,
  applyReadAllToPage,
  subscribeMessageCache,
  updateMessagePages
} from "@/lib/message/cache";
import { mergeMessagePages, unreadParamForTab, type MessageListTab } from "@/lib/message/center";
import type { ListMessagesResponse } from "@/lib/message/types";

const EMPTY_ITEMS: ListMessagesResponse["list"] = [];
export const DRAWER_PAGE_SIZE = 20;

const PAGE_SWR_OPTIONS = {
  revalidateOnFocus: false,
  revalidateIfStale: true,
  shouldRetryOnError: false,
  dedupingInterval: 1_500
};

export function useMessagePage(params: {
  tab: MessageListTab;
  page: number;
  pageSize: number;
  enabled?: boolean;
}) {
  const unread = unreadParamForTab(params.tab);
  const enabled = params.enabled ?? true;
  const key: readonly [string, number, number, boolean | "all"] | null = enabled
    ? (["messages:page", params.page, params.pageSize, unread ?? "all"] as const)
    : null;

  const { data, error, isLoading, isValidating, mutate } = useSWR<
    ListMessagesResponse,
    Error,
    readonly [string, number, number, boolean | "all"] | null
  >(
    key,
    ([, p, ps, u]) =>
      fetchMessagesPage({ page: p, pageSize: ps, unread: u === "all" ? undefined : u }),
    PAGE_SWR_OPTIONS
  );

  useEffect(() => {
    return subscribeMessageCache((event) => {
      if (event.type === "read") {
        void mutate(
          (current) => applyMessageReadToPage(current, event.id, event.readAt, unread),
          { revalidate: false }
        );
      } else if (event.type === "readAll") {
        void mutate(
          (current) => applyReadAllToPage(current, event.readAt, unread),
          { revalidate: false }
        );
      } else {
        void mutate();
      }
    });
  }, [mutate, unread]);

  return {
    items: data?.list ?? EMPTY_ITEMS,
    total: data?.total ?? data?.list.length ?? 0,
    loading: isLoading,
    refreshing: isValidating,
    error: error instanceof Error ? error : null,
    refresh: useCallback(() => mutate(), [mutate])
  };
}

type CursorKey = [string, string, number];
const fetchCursorPage = ([, cursor, pageSize]: CursorKey) =>
  fetchMessagesPage({ cursor, pageSize });

export function useDrawerMessages(open: boolean) {
  const getKey = useCallback(
    (index: number, previousPageData: ListMessagesResponse | null): CursorKey | null => {
      if (!open) return null;
      if (index === 0) return ["messages:drawer-cursor", "", DRAWER_PAGE_SIZE];
      if (!previousPageData?.nextCursor) return null;
      return ["messages:drawer-cursor", previousPageData.nextCursor, DRAWER_PAGE_SIZE];
    },
    [open]
  );

  const { data, error, isLoading, isValidating, size, setSize, mutate } =
    useSWRInfinite<ListMessagesResponse, Error>(
      getKey,
      fetchCursorPage,
      {
        keepPreviousData: true,
        revalidateAll: false,
        revalidateOnFocus: false,
        revalidateFirstPage: true,
        persistSize: true,
        shouldRetryOnError: false,
        dedupingInterval: 1_500
      }
    );

  useEffect(() => {
    return subscribeMessageCache((event) => {
      if (event.type === "read") {
        void mutate(
          (pages) => updateMessagePages(pages, (p) => applyMessageReadToPage(p, event.id, event.readAt)),
          { revalidate: false }
        );
      } else if (event.type === "readAll") {
        void mutate(
          (pages) => updateMessagePages(pages, (p) => applyReadAllToPage(p, event.readAt)),
          { revalidate: false }
        );
      } else {
        void mutate();
      }
    });
  }, [mutate]);

  const items = useMemo(() => mergeMessagePages(data), [data]);
  const lastPage = data?.[data.length - 1];
  const hasMore = Boolean(lastPage?.nextCursor);
  const loadingMore = Boolean(isValidating && data && size > data.length);

  return {
    items,
    hasMore,
    loading: isLoading,
    loadingMore,
    refreshing: isValidating,
    error: error instanceof Error ? error : null,
    loadMore: useCallback(() => {
      if (hasMore && !loadingMore) void setSize((s) => s + 1);
    }, [hasMore, loadingMore, setSize]),
    refresh: useCallback(() => mutate(), [mutate])
  };
}
