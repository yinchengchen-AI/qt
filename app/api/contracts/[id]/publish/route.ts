import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { publishContract } from "@/server/services/contract";
import { contractPublishSchema } from "@/lib/validators/contract";

/**
 * 手动发布: DRAFT → ACTIVE
 * body: { force?: boolean; reason?: string }
 *   - 正常发布 (默认): 负责人或 ADMIN, 须通过 checkPublishable 完整性校验
 *   - 强制发布 (force=true): 仅 ADMIN 且必填 reason, 跳过完整性门槛 (仍仅允许 DRAFT)
 * 正常情况下 createContract / updateContract 已自动触发, 这里是资料补齐前的手动入口
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const body = await req.json().catch(() => ({}));
      const input = contractPublishSchema.parse(body);
      const data = await publishContract(user, id, input);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
