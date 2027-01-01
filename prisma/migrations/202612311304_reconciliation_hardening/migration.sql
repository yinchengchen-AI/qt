BEGIN;
SET LOCAL lock_timeout = '10s';

-- BankTransaction: 收支方向、本方账号与 unmatch 回滚快照字段
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "direction" TEXT NOT NULL DEFAULT 'IN';
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "accountNo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "paymentPrevBankRefNo" TEXT;
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "paymentPrevReceivedAt" TIMESTAMPTZ(6);
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "paymentPrevReconcileUserId" TEXT;
ALTER TABLE "BankTransaction" ADD COLUMN IF NOT EXISTS "paymentPrevReconciledAt" TIMESTAMPTZ(6);

-- 旧 3 列去重改为含账号/方向/币种的 6 列复合唯一约束（旧索引在 PG 中是独立 UNIQUE INDEX）
ALTER TABLE "BankTransaction" DROP CONSTRAINT IF EXISTS "BankTransaction_bankRefNo_transactionDate_amount_key";
DROP INDEX IF EXISTS "BankTransaction_bankRefNo_transactionDate_amount_key";
ALTER TABLE "BankTransaction" DROP CONSTRAINT IF EXISTS "BankTx_Dedupe_Key";
ALTER TABLE "BankTransaction"
  ADD CONSTRAINT "BankTx_Dedupe_Key"
  UNIQUE ("accountNo", "bankRefNo", "transactionDate", "amount", "direction", "currency");

-- 活跃匹配对 paymentId 一对一占用：先把历史重复占用的 loser 流水释放回 UNMATCHED（保留流水行），再建部分唯一索引
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "paymentId"
           ORDER BY "matchedAt" DESC NULLS LAST, "createdAt" DESC
         ) AS rn
  FROM "BankTransaction"
  WHERE "paymentId" IS NOT NULL
    AND "deletedAt" IS NULL
    AND "matchStatus" IN ('AUTO_MATCHED', 'CONFIRMED_MATCHED', 'MANUAL_MATCHED')
)
UPDATE "BankTransaction" b
SET "matchStatus" = 'UNMATCHED',
    "paymentId" = NULL,
    "paymentPrevStatus" = NULL,
    "matchedAt" = NULL,
    "matchedById" = NULL,
    "matchScore" = NULL,
    "matchReason" = NULL
FROM ranked r
WHERE b."id" = r.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "BankTransaction_active_payment_uidx"
  ON "BankTransaction"("paymentId")
  WHERE "paymentId" IS NOT NULL
    AND "deletedAt" IS NULL
    AND "matchStatus" IN ('AUTO_MATCHED', 'CONFIRMED_MATCHED', 'MANUAL_MATCHED');

-- 导入批次表（独立无 FK：不拖垮既有测试直插虚拟 importBatchId / paymentId 的兼容性）
CREATE TABLE IF NOT EXISTS "BankImportBatch" (
  "id" TEXT NOT NULL,
  "fileName" TEXT,
  "sourceType" TEXT NOT NULL DEFAULT 'FILE',
  "accountNo" TEXT,
  "totalRows" INTEGER NOT NULL DEFAULT 0,
  "successCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "importedById" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BankImportBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "BankImportBatch_createdAt_idx" ON "BankImportBatch"("createdAt");

-- 存量按 importBatchId 聚合回填（真实成功数 = 当前存活归属该批次的流水行数；跳过/失败未知记 0，sourceType=LEGACY）
INSERT INTO "BankImportBatch"
  ("id", "fileName", "sourceType", "accountNo", "totalRows", "successCount", "skippedCount", "failedCount", "importedById", "createdAt")
SELECT
  "importBatchId",
  NULL,
  'LEGACY',
  NULL,
  COUNT(*)::INTEGER,
  COUNT(*)::INTEGER,
  0,
  0,
  (array_agg("importedById" ORDER BY "importedAt"))[1],
  MIN("importedAt")
FROM "BankTransaction"
WHERE "importBatchId" IS NOT NULL AND "importBatchId" <> ''
GROUP BY "importBatchId"
ON CONFLICT ("id") DO NOTHING;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "BankImportBatch" TO qt_app;
  END IF;
END $$;

COMMIT;
