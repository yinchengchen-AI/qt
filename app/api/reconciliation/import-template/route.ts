import { runWithRequestContext } from "@/server/http/request-context";
import { err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { attachmentHeader } from "@/server/services/export/excel";
import { getBankImportTemplate } from "@/server/services/reconciliation";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const buffer = await getBankImportTemplate(user);
      return new Response(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": attachmentHeader("银行流水导入模板.xlsx"),
          "Cache-Control": "no-store",
        },
      });
    } catch (e) {
      return err(e);
    }
  });
}
