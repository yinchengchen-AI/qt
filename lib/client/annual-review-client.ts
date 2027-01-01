import type { ApiErr, ApiOk } from "@/lib/types/api";
import type {
  AnnualReviewAction,
  AnnualReviewStateUpdateResult
} from "@/lib/types/annual-review";

export async function postAnnualReviewState(
  year: number,
  action: AnnualReviewAction,
  signal?: AbortSignal
): Promise<AnnualReviewStateUpdateResult> {
  const res = await fetch("/api/annual-review/state", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ year, action }),
    ...(signal ? { signal } : {})
  });
  const body = (await res.json().catch(() => null)) as ApiOk<AnnualReviewStateUpdateResult> | ApiErr | null;
  if (!res.ok || !body || body.code !== 0 || !("data" in body)) {
    const message = body && "message" in body ? body.message : undefined;
    throw new Error(message || `请求失败（HTTP ${res.status}）`);
  }
  return body.data;
}
