import { ok, err } from "@/server/http/api";
import { ApiError } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { importBankTransactions, parseStatementFile } from "@/server/services/reconciliation";
import { bankTransactionImportSchema } from "@/lib/validators/reconciliation";
import { ERROR_CODES } from "@/lib/types/errors";

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB, 5000 行流水远远够

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const contentType = req.headers.get("content-type") ?? "";

      let rows: Array<Record<string, unknown>>;
      let importOptions: Parameters<typeof importBankTransactions>[2];
      if (contentType.includes("multipart/form-data")) {
        // 文件导入: .xlsx / .csv, 服务端解析
        const form = await req.formData();
        const file = form.get("file");
        if (!(file instanceof File)) {
          throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "请上传流水文件", 400);
        }
        if (file.size > MAX_FILE_SIZE) {
          throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "文件超过 5MB 上限", 400);
        }
        rows = await parseStatementFile(Buffer.from(await file.arrayBuffer()), file.name);
        const accountField = form.get("accountNo");
        importOptions = {
          accountNo: typeof accountField === "string" ? accountField.trim() || undefined : undefined,
          fileName: file.name,
          sourceType: "FILE",
        };
      } else {
        // 粘贴导入: JSON 数组 或 Excel 复制的表格文本
        const raw = await req.json();
        const input = bankTransactionImportSchema.parse(raw);
        rows = input.rows;
        if (input.sourceRows && input.sourceRows.length !== input.rows.length) {
          throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "sourceRows 长度必须与 rows 一致", 400);
        }
        importOptions = {
          accountNo: input.accountNo || undefined,
          sourceRowNumbers: input.sourceRows,
          fileName: input.fileName,
          sourceType: "PASTE",
        };
      }

      const data = await importBankTransactions(user, rows, importOptions);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
