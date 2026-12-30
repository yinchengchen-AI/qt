// AI 月预算轻量状态（供系统概览与看板预算区拉取；getMonthlyBudgetStatus 自身不鉴权，路由显式卡权限）
import { err, ok } from '@/server/http/api';
import { runWithRequestContext } from '@/server/http/request-context';
import { requireSession } from '@/server/auth/session';
import { requirePermission } from '@/server/auth/permissions';
import { ACTION, RESOURCE } from '@/lib/shared/permissions';
import { getMonthlyBudgetStatus } from '@/server/services/ai/budget';

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      requirePermission(user.roleCode, RESOURCE.AI_USAGE, ACTION.READ);
      return ok(await getMonthlyBudgetStatus());
    } catch (e) {
      return err(e);
    }
  });
}
