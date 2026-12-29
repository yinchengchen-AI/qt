// 已退役墓碑: 不再读取 secret 以外的输入, 不执行任何查询或消息写入。
import { err, ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";

export async function POST() {
  return err(new ApiError(ERROR_CODES.INTERNAL_ERROR, "经营周报推送已停用", 410));
}
