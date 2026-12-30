import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { PwaRegister } from "@/components/layout/pwa-register";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session) redirect("/login");
  if (session.user.mustChangePassword) redirect("/change-password");
  return (
    <DashboardShell user={session.user}>
      {children}
      <PwaRegister />
    </DashboardShell>
  );
}
