import { z } from "zod";
import { runWithRequestContext } from "@/server/http/request-context";
import { ok, err } from "@/server/http/api";
import { requireSession } from "@/server/auth/session";
import {
  listAnnouncements,
  createAnnouncement,
} from "@/server/services/message/announcement";
import { announcementCreateSchema } from "@/lib/validators/announcement";

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().optional(),
});

export async function GET(req: Request) {
  return runWithRequestContext(req, async () => {
    try {
      const user = await requireSession();
      const url = new URL(req.url);
      const params = listQuery.parse(Object.fromEntries(url.searchParams));
      const data = await listAnnouncements(user, params);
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
      const input = announcementCreateSchema.parse(body);
      const data = await createAnnouncement(user, input);
      return ok(data);
    } catch (e) {
      return err(e);
    }
  });
}
