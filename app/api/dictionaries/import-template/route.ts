import { runWithRequestContext } from "@/server/http/request-context";
import { ApiError, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { ERROR_CODES } from "@/lib/types/errors";
import { attachmentHeader } from "@/server/services/export/excel";
import { buildDictTemplateBuffer } from "@/server/services/admin/dictionary-import";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const category = new URL(req.url).searchParams.get("category")?.trim() ?? "";
      if (!category) {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "category 必填", 400);
      }
      const buffer = await buildDictTemplateBuffer(user, category);
      return new Response(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachmentHeader(`字典导入模板_${category}.xlsx`),
          "Cache-Control": "no-store",
        },
      });
    } catch (e) {
      return err(e);
    }
  });
}
