import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
const base = path.join(process.cwd(), "prisma/migrations");
const migrationDirs = readdirSync(base)
  .filter((d) => existsSync(path.join(base, d, "migration.sql")))
  .sort();
const targetDirs = migrationDirs.filter((d) => d.endsWith("_message_archive_grant_qt_app"));
const readTargetSql = () => {
  expect(targetDirs).toHaveLength(1);
  return readFileSync(path.join(base, targetDirs[0]!, "migration.sql"), "utf8");
};
describe("MessageArchive qt_app GRANT 回填迁移合同", () => {
  it("迁移目录唯一且排在全部已提交迁移之后", () => {
    expect(targetDirs).toHaveLength(1);
    expect(migrationDirs[migrationDirs.length - 1]).toBe(targetDirs[0]);
    expect(targetDirs[0]! > "202612290001_system_menu_redesign").toBe(true);
  });
  it("含幂等 GRANT、角色存在保护、lock_timeout 短事务且无破坏性 DDL/DML", () => {
    const sql = readTargetSql();
    const body = sql.replace(/--.*$/gm, "");
    expect(body).toContain('GRANT ALL ON TABLE "MessageArchive" TO qt_app;');
    expect(body).toContain("pg_roles");
    expect(body).toContain("rolname = 'qt_app'");
    expect(body).toContain("BEGIN;");
    expect(body).toContain("SET LOCAL lock_timeout = '5s';");
    expect(body.trim().endsWith("COMMIT;")).toBe(true);
    expect(body).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|UPDATE\s+"Role"/i);
  });
  it("历史 20260801132739 迁移文件字节级未改动（SHA-256 锁定）", () => {
    const historical = readFileSync(
      path.join(base, "20260801132739_message_archive", "migration.sql")
    );
    expect(createHash("sha256").update(historical).digest("hex")).toBe(
      "ee798863347317522105607518d60efbd6f4c4035a5bf480b0a2ecb9256cdec4"
    );
  });
});
