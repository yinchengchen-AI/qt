import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { getDictUsages } from "@/server/services/admin/dictionary";

const usagesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const { id } = await params;
      const { page, pageSize } = usagesQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
      return ok(await getDictUsages(user, id, { page, pageSize }));
    } catch (e) {
      return err(e);
    }
  });
}
