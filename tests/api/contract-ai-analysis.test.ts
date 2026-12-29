import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/contracts/[id]/ai-analysis/route";

describe("GET /api/contracts/[id]/ai-analysis (已退役墓碑)", () => {
  it("固定返回 410，不触发模型调用", async () => {
    const res = await GET();
    expect(res.status).toBe(410);
    const json = await res.json();
    expect(json.code).toBe(410);
    expect(json.details?.code).toBe("LEGACY_CONTRACT_AI_RETIRED");
  });
});
