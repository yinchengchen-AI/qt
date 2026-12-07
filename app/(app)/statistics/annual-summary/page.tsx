"use client";

import { Suspense } from "react";
import { Spin } from "antd";
import { Page } from "@/components/page";
import { AnnualSummaryClient } from "@/components/statistics/annual-summary-client";

export default function AnnualSummaryPage() {
  return (
    <Suspense fallback={<Page><div style={{ textAlign: "center", padding: 80 }}><Spin /></div></Page>}>
      <AnnualSummaryClient />
    </Suspense>
  );
}
