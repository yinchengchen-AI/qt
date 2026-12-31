// POST /api/files/presign-upload
// body: { filename, mimeType, size, contractId?, invoiceId?, isDeliverable? }
// 鉴权 + 校验 + 创建 Attachment 记录 + 返回同源代理上传 URL（/api/files/upload/<id>，非 MinIO 直连 URL）
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { isMinioEnabled } from "@/server/config/env";
import { presignUpload } from "@/server/storage/presign";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { presignUploadBodySchema } from "@/lib/validators/upload";

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      if (!isMinioEnabled()) {
        throw new ApiError(
          ERROR_CODES.INTERNAL_ERROR,
          "MinIO 未配置,请联系管理员",
          503,
        );
      }
      const user = await requireSession();
      const raw = await req.json();
      const body = presignUploadBodySchema.parse(raw);
      const result = await presignUpload({
        filename: body.filename,
        mimeType: body.mimeType,
        size: body.size,
        contractId: body.contractId ?? null,
        invoiceId: body.invoiceId ?? null,
        employeeProfileId: body.employeeProfileId ?? null,
        // 合同交付物附件标记; 落库前 server/storage/presign.ts 校验 admin / 签订人 / 负责人
        isDeliverable: body.isDeliverable === true,
        // PR6:附件分类(头像/身份证正反/证书/通用)
        category: body.category,
        uploadedById: user.id,
      });
      return ok(result);
    } catch (e) {
      return err(e);
    }
  });
}
