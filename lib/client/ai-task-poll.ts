export type ClientTaskStatus<T = unknown> = {
  id: string;
  kind: string;
  status: "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED";
  stage: string | null;
  createdAt: string;
  finishedAt: string | null;
  result: T | null;
  error: { code: string; message: string } | null;
  usageLogId: string | null;
};

async function parseEnvelope<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => null)) as { code?: number; data?: T; message?: string } | null;
  if (!res.ok || !body || body.code !== 0) throw new Error(body?.message || `请求失败 (${res.status})`);
  return body.data as T;
}

export async function postAiJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ?? null
  });
  return parseEnvelope<T>(res);
}

export async function getAiJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { credentials: "include", signal: signal ?? null });
  return parseEnvelope<T>(res);
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function pollTaskResult<T>(
  taskId: string,
  opts?: { signal?: AbortSignal; onUpdate?: (view: ClientTaskStatus<T>) => void; timeoutMs?: number }
): Promise<{ result: T; task: ClientTaskStatus<T> }> {
  const startedAt = Date.now();
  const timeoutMs = opts?.timeoutMs ?? 10 * 60 * 1000;
  while (true) {
    const view = await getAiJson<ClientTaskStatus<T>>(`/api/ai/tasks/${encodeURIComponent(taskId)}`, opts?.signal);
    opts?.onUpdate?.(view);
    if (view.status === "SUCCEEDED") {
      if (view.result === null || view.result === undefined) throw new Error("AI 任务未返回结果");
      return { result: view.result, task: view };
    }
    if (view.status === "FAILED") throw new Error(view.error?.message || "AI 任务处理失败");
    if (Date.now() - startedAt >= timeoutMs) throw new Error("任务仍在后台处理，可稍后刷新页面查看结果");
    await sleepWithSignal(Date.now() - startedAt < 120_000 ? 2_000 : 5_000, opts?.signal);
  }
}
