// POST /api/files/[id]/presign-download
// 鉴权(本人/ADMIN/FINANCE/合同 owner)+ 校验对象存在 + 返回 GET 预签名 URL
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { isMinioEnabled } from "@/server/config/env";
import { presignDownload } from "@/server/storage/presign";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      if (!isMinioEnabled()) {
        throw new ApiError(ERROR_CODES.INTERNAL_ERROR, "MinIO 未配置", 503);
      }
      const user = await requireSession();
      const { id } = await params;
      const result = await presignDownload({
        attachmentId: id,
        userId: user.id,
      });
      return ok(result);
    } catch (e) {
      return err(e);
    }
  });
}
