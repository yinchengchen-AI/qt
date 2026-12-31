import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import { listContracts, createContract } from "@/server/services/contract";
import { contractCreateSchema, contractListQuerySchema } from "@/lib/validators/contract";

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const params = contractListQuerySchema.parse(Object.fromEntries(url.searchParams));
      const data = await listContracts(user, {
        ...params,
        // mine=true 时服务端从 session 注入 ownerUserId, 忽略客户端传入的任何他人 id (防越权枚举);
        // 否则 ownerUserId 只是列表"负责人"筛选条件 (读开放现状, 写仍按归属守门)
        ownerUserId: params.mine === "true" ? user.id : params.ownerUserId,
      });
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}

export async function POST(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const body = await req.json();
      const input = contractCreateSchema.parse(body);
      const data = await createContract(user, input);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
