import { runWithRequestContext } from "@/server/http/request-context";
import { ApiError, err, ok } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { ERROR_CODES } from "@/lib/types/errors";
import { previewDictImport, type ImportMode } from "@/server/services/admin/dictionary-import";

const MAX_FILE_SIZE = 2 * 1024 * 1024;

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请上传 Excel 文件（file 字段）", 400);
      }
      if (!file.name.toLowerCase().endsWith(".xlsx")) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅支持 .xlsx 格式文件", 400);
      }
      if (file.size > MAX_FILE_SIZE) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件大小不能超过 2MB", 400);
      }
      const categoryRaw = form.get("category");
      const category = typeof categoryRaw === "string" ? categoryRaw.trim() : "";
      if (!category) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "category 必填", 400);
      }
      const mode: ImportMode = form.get("mode") === "upsertLabel" ? "upsertLabel" : "createOnly";
      const buffer = Buffer.from(await file.arrayBuffer());
      return ok(await previewDictImport(user, { category, buffer, mode }));
    } catch (e) {
      return err(e);
    }
  });
}
