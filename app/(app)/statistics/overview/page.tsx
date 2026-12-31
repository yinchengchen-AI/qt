import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/server/auth";
import { StatisticsOverviewClient } from "./_components/overview-client";
export default async function StatisticsOverviewPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");
  return <StatisticsOverviewClient user={session.user} />;
}
