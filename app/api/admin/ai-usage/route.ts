// AI 用量看板 + 分页明细 —— 薄壳，业务逻辑在 server/services/ai/usage.ts
// 支持过滤: feature / model / userId / userKeyword / status / cacheHit / feedback / 时间范围
import { z } from 'zod';
import { ok, err } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { aiUsageFilterSchema, getAiUsageDashboard } from '@/server/services/ai/usage';

const query = aiUsageFilterSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const p = query.parse(Object.fromEntries(url.searchParams));
      const { from: fromRaw, to: toRaw, cacheHit, ...rest } = p;
      const from = fromRaw ? new Date(fromRaw) : undefined;
      const to = toRaw ? new Date(toRaw) : undefined;
      const result = await getAiUsageDashboard(user, {
        ...rest,
        ...(cacheHit === undefined ? {} : { cacheHit: cacheHit === 'true' }),
        ...(from && !Number.isNaN(from.getTime()) ? { from } : {}),
        ...(to && !Number.isNaN(to.getTime()) ? { to } : {}),
      });
      return ok(result);
    } catch (e) {
      return err(e);
    }
  });
}
