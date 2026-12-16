import type { ErrorCode } from "@/lib/types/errors";

export type ApiOk<T> = { code: 0; data: T; message?: string };
export type ApiErr = { code: number; errorCode: ErrorCode; message: string; details?: unknown };
