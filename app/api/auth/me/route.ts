import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { ok } from "@/server/http/api";

export async function GET() {
  const session = await getServerSession(authOptions);
  return ok({ user: session?.user ?? null });
}
