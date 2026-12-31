import { Suspense } from "react";
import { Skeleton } from "antd";
import { Page } from "@/components/ui/page";
import { MessagesCenter } from "@/app/(app)/messages/_components/messages-center";

export default function MessagesPage() {
  return (
    <Suspense
      fallback={
        <Page>
          <Skeleton active paragraph={{ rows: 8 }} />
        </Page>
      }
    >
      <MessagesCenter />
    </Suspense>
  );
}
