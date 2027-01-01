import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
const migrationsDir = path.join(process.cwd(), "prisma/migrations");
const dirs = readdirSync(migrationsDir)
  .filter((d) => existsSync(path.join(migrationsDir, d, "migration.sql")))
  .sort();
describe("AnnualReviewUserState 迁移合同", () => {
  it("新迁移唯一且排在全部已提交迁移最后（> 202612311306）", () => {
    const matched = dirs.filter((d) => d.endsWith("_annual_review_user_state"));
    expect(matched).toEqual(["202701010001_annual_review_user_state"]);
    expect(dirs[dirs.length - 1]).toBe(matched[0]);
    expect(matched[0]! > "202612311306_payment_confirmed_at").toBe(true);
  });
  it("含短锁事务、qt_app 角色保护与幂等 GRANT，无破坏性 DDL/DML", () => {
    const sql = readFileSync(path.join(migrationsDir, "202701010001_annual_review_user_state/migration.sql"), "utf8");
    const body = sql.replace(/--.*$/gm, "");
    expect(body).toContain('CREATE TABLE "AnnualReviewUserState"');
    expect(body).toContain('CREATE UNIQUE INDEX "AnnualReviewUserState_userId_reviewYear_key"');
    expect(body).toContain("GRANT ALL ON TABLE \"AnnualReviewUserState\" TO qt_app;");
    expect(body).toContain("pg_roles");
    expect(body).toContain("rolname = 'qt_app'");
    expect(body).toContain("BEGIN;");
    expect(body).toContain("SET LOCAL lock_timeout = '5s';");
    expect(body.trim().endsWith("COMMIT;")).toBe(true);
    expect(body).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|UPDATE\s+"Role"/i);
  });
});
