-- Task 1 (2A): 发票申请单号 applicationNo / 正式号 invoiceNo 分离 + 客户开票资料
--
-- 1) Invoice.applicationNo: 全表唯一非空申请单号。
--    schema 侧 @default(cuid()) 由 Prisma Client 生成, 不落 SQL DEFAULT (零 drift);
--    存量回填优先复用已有 invoiceNo, 无正式号的退化为 APP-<id> 占位。
-- 2) Invoice.invoiceNo: 正式发票号改可空; 全量唯一约束降级为部分唯一索引
--    (仅约束非空值, 软删行继续占号, 正式发票号永不复用)。
-- 3) Customer 增加 6 个可空开票资料列。
--
-- 幂等: 列用 IF NOT EXISTS, 约束/索引先 DROP IF EXISTS 再建, 可安全重放。

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1) applicationNo
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "applicationNo" TEXT;
UPDATE "Invoice"
SET "applicationNo" = COALESCE(NULLIF(BTRIM("invoiceNo"), ''), 'APP-' || "id")
WHERE "applicationNo" IS NULL;
ALTER TABLE "Invoice" ALTER COLUMN "applicationNo" SET NOT NULL;
ALTER TABLE "Invoice" DROP CONSTRAINT IF EXISTS "Invoice_applicationNo_key";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_applicationNo_key" UNIQUE ("applicationNo");

-- 2) invoiceNo 可空 + 部分唯一索引
--    现有 "Invoice_invoiceNo_key" 在 PG 中可能表现为 constraint 或独立 index, 两个 DROP 都写
ALTER TABLE "Invoice" DROP CONSTRAINT IF EXISTS "Invoice_invoiceNo_key";
DROP INDEX IF EXISTS "Invoice_invoiceNo_key";
ALTER TABLE "Invoice" ALTER COLUMN "invoiceNo" DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "Invoice_invoiceNo_key"
  ON "Invoice"("invoiceNo") WHERE "invoiceNo" IS NOT NULL;

-- 3) Customer 开票资料
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "invoiceTitle" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "invoiceTaxNo" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "invoiceBankName" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "invoiceBankAccount" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "invoiceAddress" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "invoicePhone" TEXT;

COMMIT;
