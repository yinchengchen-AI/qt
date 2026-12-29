import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

describe("系统菜单重构 schema 与迁移 SQL 合同", () => {
  it("4 张新表在 Prisma Client 元数据中注册", () => {
    for (const m of ["SystemConfig", "JobRun", "AiUsageDailyStat", "ArchiveBatch"]) {
      expect(Boolean((Prisma as unknown as Record<string, unknown>)[`${m}ScalarFieldEnum`])).toBe(true);
    }
  });

  it("AiUsageDailyStat 含支撑 13 项汇总指标的完整列", () => {
    const fields = (Prisma as unknown as Record<string, Record<string, string>>).AiUsageDailyStatScalarFieldEnum ?? {};
    for (const f of ["date", "feature", "model", "userId", "callCount", "successCount", "cacheHitCount", "promptTokens", "completionTokens", "reasoningTokens", "promptCacheHitTokens", "billedPages", "nonCacheCount", "nonCacheSuccessCount", "costEstimate", "latencySumMs", "helpfulCount", "inaccurateCount"]) {
      expect(f in fields).toBe(true);
    }
  });

  it("迁移 SQL 为所有新表显式 GRANT qt_app 且含部分唯一索引与权限迁移", () => {
    const base = path.join(process.cwd(), "prisma/migrations");
    const dir = readdirSync(base).find((d) => d.endsWith("_system_menu_redesign"));
    expect(dir).toBeTruthy();
    const sql = readFileSync(path.join(base, dir!, "migration.sql"), "utf8");
    for (const t of ["SystemConfig", "JobRun", "AiUsageDailyStat", "ArchiveBatch"]) {
      expect(sql).toContain(`GRANT ALL ON TABLE "${t}" TO qt_app;`);
    }
    expect(sql).toContain(`"JobRun_one_running_per_job"`);
    expect(sql).toContain(`WHERE "status" = 'RUNNING'`);
    expect(sql).toContain(`DROP CONSTRAINT IF EXISTS "Customer_unifiedSocialCreditCode_key"`);
    expect(sql).toContain(`"unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL`);
    expect(sql).toContain(`"SYSTEM_OPS"`);
    expect(sql).toContain(`'LOGIN_FAIL'`);
  });
});
