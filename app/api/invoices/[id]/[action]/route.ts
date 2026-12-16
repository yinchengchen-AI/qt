import { ok, err, ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { invoiceAction } from "@/server/services/invoice";
import {
  invoiceActionSchema,
  type InvoiceActionInput,
} from "@/lib/validators/invoice";

const ACTIONS: ReadonlySet<InvoiceActionInput["action"]> = new Set([
  "submit",
  "issue",
  "reject",
  "void",
  "red-flush",
  "withdraw",
  "resubmit",
]);

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; action: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id, action } = await params;
      if (!ACTIONS.has(action as InvoiceActionInput["action"])) {
        throw new ApiError(ERROR_CODES.NOT_FOUND, `未知动作: ${action}`, 404);
      }
      const body = await req.json().catch(() => ({}));
      const parsed = invoiceActionSchema.omit({ action: true }).parse(body);
      const data = await invoiceAction(user, id, {
        action: action as InvoiceActionInput["action"],
        ...parsed,
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
