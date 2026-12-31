-- 核心业务止损基础（仅增量，不修改历史迁移）：
--   1) MessageType 增加 PAYMENT_RETURNED：回款退回重录通知登记人；
--   2) Payment.origin 显式区分系统开票预建计划(SYSTEM_INVOICE_PLAN)、手工登记(MANUAL)、
--      完结/补录强制确认(FORCE_BACKFILL)，替代仅靠 paymentNo 后缀判断；
--   3) 回填存量 -PLANNED 记录并建立 (origin, status) 索引。
-- 枚举新增值不在同一事务内立即写入；PG 12+ 支持事务内 ALTER TYPE ADD VALUE。

BEGIN;

ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'PAYMENT_RETURNED';

ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "origin" TEXT NOT NULL DEFAULT 'MANUAL';

UPDATE "Payment"
SET "origin" = 'SYSTEM_INVOICE_PLAN'
WHERE "paymentNo" LIKE '%-PLANNED'
  AND "origin" = 'MANUAL';

CREATE INDEX IF NOT EXISTS "Payment_origin_status_idx" ON "Payment"("origin", "status");

COMMIT;
