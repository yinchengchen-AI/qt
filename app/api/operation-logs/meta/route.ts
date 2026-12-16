// 操作日志过滤元数据（仅 ADMIN）：日志里真实出现过的 entity / action / actor
// 供列表页搜索区动态生成下拉选项，避免前端硬编码候选值
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getOperationLogMeta } from "@/server/services/admin/operation-log";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      return ok(await getOperationLogMeta(user));
    } catch (e) {
      return err(e);
    }
  });
}
