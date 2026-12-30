import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/server/auth";
import { ChangePasswordClient } from "./change-password-client";

export default async function ChangePasswordPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");
  if (!session.user.mustChangePassword) redirect("/dashboard");

  return (
    <ChangePasswordClient
      name={session.user.name || session.user.employeeNo}
      employeeNo={session.user.employeeNo}
    />
  );
}
