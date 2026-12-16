import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db/prisma";

describe("CertificateExpiryNotice schema 回归", () => {
  it("建表字段与 Prisma 模型一致", async () => {
    const rows = await prisma.$queryRaw<Array<{ columnName: string }>>`
      SELECT "column_name" AS "columnName"
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'CertificateExpiryNotice'
      ORDER BY "column_name"
    `;
    expect(rows.map((row) => row.columnName)).toEqual([
      "certificateId",
      "id",
      "sentAt",
      "threshold"
    ]);
  });

  it("certificateId + threshold 有唯一索引，并保留查询索引", async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'CertificateExpiryNotice'
    `;
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        indexname: "CertificateExpiryNotice_certificateId_threshold_key"
      }),
      expect.objectContaining({
        indexname: "CertificateExpiryNotice_certificateId_idx"
      }),
      expect.objectContaining({
        indexname: "CertificateExpiryNotice_sentAt_idx"
      })
    ]));
    const unique = rows.find((row) => row.indexname === "CertificateExpiryNotice_certificateId_threshold_key");
    expect(unique?.indexdef).toContain("UNIQUE");
    expect(unique?.indexdef).toContain("certificateId");
    expect(unique?.indexdef).toContain("threshold");
  });

  it("qt_app 拥有运行时所需表权限", async () => {
    const rows = await prisma.$queryRaw<Array<{ privilegeType: string }>>`
      SELECT "privilege_type" AS "privilegeType"
      FROM information_schema.table_privileges
      WHERE table_schema = 'public'
        AND table_name = 'CertificateExpiryNotice'
        AND grantee = 'qt_app'
    `;
    expect(new Set(rows.map((row) => row.privilegeType))).toEqual(
      new Set(["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"])
    );
  });
});
