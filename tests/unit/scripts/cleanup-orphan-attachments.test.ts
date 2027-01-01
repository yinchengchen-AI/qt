import { describe, expect, it } from "vitest";

async function loadScript() {
  return import("@/scripts/ops/cleanup-orphan-attachments").catch(() => null);
}

describe("cleanup-orphan-attachments 纯保护规则", () => {
  it("从 JSON 数组提取字符串与 {id}，忽略畸形项并保留已有集合", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    const ids = new Set(["existing"]);
    mod.collectAttachmentIdsFromJson(["a", { id: "b" }, { id: "" }, { id: 123 }, null, "  ", { other: "c" }], ids);
    mod.collectAttachmentIdsFromJson({ id: "not-top-level" }, ids);
    expect([...ids].sort()).toEqual(["a", "b", "existing"]);
  });

  it("年龄、软删、tmp 前缀、三个父 FK、deliverable 和引用集合逐项独立排除", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    const cutoff = new Date("2026-06-08T00:00:00.000Z");
    const old = new Date("2026-06-07T23:59:59.999Z");
    const base = {
      objectKey: "tmp/2026/05/file.txt",
      uploadedAt: old,
      deletedAt: null,
      contractId: null,
      invoiceId: null,
      employeeProfileId: null,
      isDeliverable: false,
    };
    const rows = [
      { ...base, id: "b-eligible" },
      { ...base, id: "a-eligible", isDeliverable: undefined },
      { ...base, id: "cutoff-equal", uploadedAt: cutoff },
      { ...base, id: "recent", uploadedAt: new Date("2026-06-08T00:00:00.001Z") },
      { ...base, id: "deleted", deletedAt: old },
      { ...base, id: "contract", contractId: "c" },
      { ...base, id: "invoice", invoiceId: "i" },
      { ...base, id: "profile", employeeProfileId: "p" },
      { ...base, id: "not-tmp", objectKey: "contracts/c/file.txt" },
      { ...base, id: "deliverable", isDeliverable: true },
      { ...base, id: "referenced" },
    ];
    expect(mod.selectOrphanCandidates(rows, new Set(["referenced"]), cutoff).map((row: { id: string }) => row.id)).toEqual(["a-eligible", "b-eligible"]);
  });
});

describe("parseCleanupOrphanArgs", () => {
  it("默认 dry-run，支持两种天数形式和 ids trim/dedupe", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    expect(mod.parseCleanupOrphanArgs([])).toEqual({ apply: false });
    expect(mod.parseCleanupOrphanArgs(["--dry-run"])).toEqual({ apply: false });
    expect(mod.parseCleanupOrphanArgs(["--apply", "--older-than-days=8", "--ids= a, b,a, ,c "])).toEqual({ apply: true, olderThanDays: 8, candidateIds: ["a", "b", "c"] });
    expect(mod.parseCleanupOrphanArgs(["--older-than-days", "9"])).toEqual({ apply: false, olderThanDays: 9 });
  });

  it("冲突模式、非法/缺失天数、未知参数、空 ids 与超过 1000 个 id 均明确报错", async () => {
    const mod = await loadScript();
    expect(mod).not.toBeNull();
    if (!mod) return;
    for (const argv of [
      ["--apply", "--dry-run"],
      ["--older-than-days=0"],
      ["--older-than-days=-1"],
      ["--older-than-days=1.5"],
      ["--older-than-days=abc"],
      ["--older-than-days"],
      ["--unknown"],
      ["--ids= , "],
      [`--ids=${Array.from({ length: 1001 }, (_, index) => `id${index}`).join(",")}`],
    ]) {
      expect(() => mod.parseCleanupOrphanArgs(argv), argv.join(" ")).toThrow();
    }
  });
});
