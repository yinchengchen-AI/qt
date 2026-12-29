import { z } from "zod";
import { ok, err } from "@/server/http/api";
import { runWithRequestContext } from "@/server/http/request-context";
import { requireSession } from "@/server/auth/session";
import { listConfigsByScope, writeConfigOverrides } from "@/server/services/system/config";

const scopeSchema = z.enum(["system", "ai", "operationLog"]);

const putBodySchema = z
  .object({ values: z.record(z.string(), z.unknown()) })
  .refine((o) => Object.keys(o.values).length > 0, "values 不能为空");

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const scope = scopeSchema.parse(new URL(req.url).searchParams.get("scope"));
      return ok(await listConfigsByScope(user, scope));
    } catch (e) {
      return err(e);
    }
  });
}

export async function PUT(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = putBodySchema.parse(await req.json().catch(() => ({})));
      return ok(await writeConfigOverrides(user, body.values));
    } catch (e) {
      return err(e);
    }
  });
}
