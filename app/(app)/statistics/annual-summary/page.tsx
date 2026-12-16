"use client";

import { Suspense } from "react";
import { Spin } from "antd";
import { Page } from "@/components/ui/page";
import { AnnualSummaryClient } from "@/app/(app)/statistics/annual-summary/_components/annual-summary-client";

export default function AnnualSummaryPage() {
  return (
    <Suspense fallback={<Page><div style={{ textAlign: "center", padding: 80 }}><Spin /></div></Page>}>
      <AnnualSummaryClient />
    </Suspense>
  );
}
