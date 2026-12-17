import { z } from "zod";
import { err, ok } from "@/server/http/api";
import { resolveStatsRange } from "@/lib/shared/date-range";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { annualSummaryQuerySchema } from "@/lib/validators/annual-summary";
import { assertAnnualYear } from "@/server/services/statistics/annual-summary";
import { generateBusinessReport } from "@/server/services/ai/report-generation";
import {
  collectAnnualBusinessReportData,
  collectBusinessReportData
} from "@/server/services/statistics/business-report-data";

const query = z.object({
  year: annualSummaryQuerySchema.shape.year,
  range: z.enum(["month", "quarter", "year"]).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  force: z.enum(["1"]).optional()
}).superRefine((value, context) => {
  if (value.year !== undefined && (value.range || value.from || value.to)) {
    context.addIssue({ code: "custom", path: ["year"], message: "year 不能与 range/from/to 混用" });
  }
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const parsed = query.parse(Object.fromEntries(new URL(req.url).searchParams));
      if (parsed.year !== undefined) assertAnnualYear(parsed.year);
      const data = parsed.year !== undefined
        ? await collectAnnualBusinessReportData(user, parsed.year)
        : await collectBusinessReportData(
            user,
            resolveStatsRange({ preset: parsed.range, from: parsed.from, to: parsed.to })
          );
      const cacheScope = parsed.year !== undefined
        ? `annual:${parsed.year}:${user.id}:${user.roleCode}`
        : `${user.id}:${user.roleCode}`;
      const report = await generateBusinessReport(data, {
        userId: user.id,
        cacheScope,
        force: parsed.force === "1"
      });
      return ok(report);
    } catch (e) {
      return err(e);
    }
  });
}
