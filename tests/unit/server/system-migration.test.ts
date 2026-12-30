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

  it("迁移拆为 3 段带 lock_timeout 的短事务并按安全锁顺序执行", () => {
    const sql = readFileSync(
      path.join(process.cwd(), "prisma/migrations/202612290001_system_menu_redesign/migration.sql"),
      "utf8",
    );
    const body = sql.replace(/--.*$/gm, "");
    expect(body.match(/\bBEGIN;/g)).toHaveLength(3);
    expect(body.match(/\bCOMMIT;/g)).toHaveLength(3);
    expect(body.match(/SET LOCAL lock_timeout = '5s';/g)).toHaveLength(3);
    expect(body.trim().endsWith("COMMIT;")).toBe(true);

    const segments = body.split("COMMIT;").map((s) => s.trim()).filter(Boolean);
    expect(segments).toHaveLength(3);
    for (const segment of segments) {
      expect(segment.startsWith("BEGIN;\nSET LOCAL lock_timeout = '5s';")).toBe(true);
    }

    const [tx1, tx2, tx3] = segments as [string, string, string];
    expect(tx1.match(/CREATE TABLE IF NOT EXISTS/g)).toHaveLength(4);
    expect(tx1.match(/GRANT ALL ON TABLE/g)).toHaveLength(4);
    expect(tx1).not.toContain('UPDATE "OperationLog"');
    expect(tx1).not.toContain("Customer");

    expect(tx2).toContain('CREATE INDEX IF NOT EXISTS "OperationLog_entity_action_at_idx"');
    expect(tx2).not.toContain("UPDATE");
    expect(tx2).not.toContain("DO");
    expect(tx2).not.toContain("Customer");

    const updateIdx = tx3.indexOf('UPDATE "OperationLog"');
    const doIdx = tx3.indexOf("DO $$");
    const dropIdx = tx3.indexOf("DROP CONSTRAINT");
    expect(updateIdx).toBeGreaterThan(tx3.indexOf("BEGIN;"));
    expect(updateIdx).toBeLessThan(doIdx);
    expect(doIdx).toBeLessThan(dropIdx);
    expect(tx3.indexOf("COMMIT;")).toBe(-1);
  });
});
