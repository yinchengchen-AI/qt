import { notFound } from "next/navigation";
import { isAnnualReviewYearAllowed } from "@/lib/annual-review/campaign";
import { AnnualReviewPlayer } from "./_components/annual-review-player";
export default async function AnnualReviewPage({
  params
}: {
  params: Promise<{ year: string }>;
}) {
  const { year: rawYear } = await params;
  if (!/^\d{4}$/.test(rawYear)) notFound();
  const year = Number(rawYear);
  if (!isAnnualReviewYearAllowed(year)) notFound();
  return <AnnualReviewPlayer year={year} />;
}
