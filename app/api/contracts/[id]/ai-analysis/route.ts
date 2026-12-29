// 旧薄摘要接口已退役: 新合同研判走 GET/POST /api/contracts/[id]/ai-review。
import { err, ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";

export async function GET() {
  return err(new ApiError(
    ERROR_CODES.INTERNAL_ERROR,
    "旧版合同 AI 摘要已停用，请使用合同详情中的「合同研判」（基于合同原件）",
    410,
    { code: "LEGACY_CONTRACT_AI_RETIRED" }
  ));
}
