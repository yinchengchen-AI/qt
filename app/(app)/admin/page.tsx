import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth/session";
import { resolveAdminLanding } from "@/lib/shared/admin-nav";

export default async function AdminIndex() {
  const user = await getSessionUser();
  redirect(user ? resolveAdminLanding(user.permissions) : "/dashboard");
}
