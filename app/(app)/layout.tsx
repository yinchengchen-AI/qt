import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { PwaRegister } from "@/components/layout/pwa-register";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    // 携带已失效会话 Cookie(被顶号/禁用/过期)回跳带 session-revoked 提示;
    // 无 Cookie 的普通未登录访问保持纯净 /login。
    const store = await cookies();
    const hasSessionCookie = store.getAll().some(
      (c) =>
        c.name === "next-auth.session-token" ||
        c.name === "__Secure-next-auth.session-token" ||
        c.name.startsWith("next-auth.session-token.") ||
        c.name.startsWith("__Secure-next-auth.session-token.")
    );
    redirect(hasSessionCookie ? "/login?reason=session-revoked" : "/login");
  }
  if (session.user.mustChangePassword) redirect("/change-password");
  return (
    <DashboardShell user={session.user}>
      {children}
      <PwaRegister />
    </DashboardShell>
  );
}
