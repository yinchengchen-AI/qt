import { ok, err, ApiError } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getContractRisk } from "@/server/services/contract/workbench";
import { analyzeContractRisk } from "@/server/services/ai/contract-ai";
import type { RiskReport } from "@/server/services/contract/risk-report";
import { ERROR_CODES } from "@/lib/types/errors";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      // ?force=1 跳过缓存读取 (前端"重新生成"), 仍写新缓存与用量日志
      const force = new URL(req.url).searchParams.get("force") === "1";
      // getContractRisk 复用合同读权限 (读放开 + contract:read), 内含实时算分与报告契约
      const detail = await getContractRisk(user, id);
      if (!detail) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
      const report: RiskReport = {
        contractId: detail.contractId,
        contractNo: detail.contractNo,
        riskScore: detail.score,
        riskLevel: detail.level,
        asOf: detail.asOf,
        dimensions: detail.dimensions,
        weightedScore: detail.weightedScore,
        recommendations: detail.recommendations,
        trendSummary: detail.trendSummary
      };
      const data = await analyzeContractRisk(report, {
        customerName: detail.customerName,
        title: detail.title,
        totalAmount: detail.totalAmount,
        paidAmount: detail.paidAmount,
        invoicedAmount: detail.invoicedAmount,
        daysOverdue: detail.daysOverdue
      }, { userId: user.id, force });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
