// AI 用量明细导出（AI_USAGE.EXPORT，业务与权限校验在 exportAiUsageLogs）
import { err } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { attachmentHeader, exportMaxRows } from '@/server/services/export/excel';
import { aiUsageFilterSchema, exportAiUsageLogs } from '@/server/services/ai/usage';

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const p = aiUsageFilterSchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      const { from: fromRaw, to: toRaw, cacheHit, ...rest } = p;
      const from = fromRaw ? new Date(fromRaw) : undefined;
      const to = toRaw ? new Date(toRaw) : undefined;
      const { buffer, fileName } = await exportAiUsageLogs(user, {
        page: 1,
        pageSize: exportMaxRows(),
        ...rest,
        ...(cacheHit === undefined ? {} : { cacheHit: cacheHit === 'true' }),
        ...(from && !Number.isNaN(from.getTime()) ? { from } : {}),
        ...(to && !Number.isNaN(to.getTime()) ? { to } : {}),
      });
      return new Response(new Uint8Array(buffer), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': attachmentHeader(fileName),
          'Cache-Control': 'no-store',
        },
      });
    } catch (e) {
      return err(e);
    }
  });
}
