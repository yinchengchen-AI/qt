"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { recordRuntimeRoute, resetRuntimeRouteStack } from "@/lib/client/route-history";

/** 挂在 DashboardShell 内：记录本标签页内的 push/replace/pop，避免把外部来源当 router.back() 目标。 */
export function RouteHistoryTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const modeRef = useRef<"push" | "replace" | "pop" | "idle">("idle");
  const initializedRef = useRef(false);
  const searchKey = searchParams.toString();

  useEffect(() => {
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    resetRuntimeRouteStack(currentUrl);
    initializedRef.current = true;

    const originalPush = window.history.pushState.bind(window.history);
    const originalReplace = window.history.replaceState.bind(window.history);
    const pushState: typeof window.history.pushState = (data, unused, url) => {
      modeRef.current = "push";
      originalPush(data, unused, url);
    };
    const replaceState: typeof window.history.replaceState = (data, unused, url) => {
      modeRef.current = "replace";
      originalReplace(data, unused, url);
    };
    const onPopState = () => {
      modeRef.current = "pop";
    };

    window.history.pushState = pushState;
    window.history.replaceState = replaceState;
    window.addEventListener("popstate", onPopState);
    return () => {
      if (window.history.pushState === pushState) window.history.pushState = originalPush;
      if (window.history.replaceState === replaceState) window.history.replaceState = originalReplace;
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  useEffect(() => {
    if (!initializedRef.current) return;
    const currentUrl = `${pathname}${searchKey ? `?${searchKey}` : ""}`;
    const mode = modeRef.current === "idle" ? "replace" : modeRef.current;
    recordRuntimeRoute(mode, currentUrl);
    modeRef.current = "idle";
  }, [pathname, searchKey]);

  return null;
}
