BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE "PaymentAllocation" (
  "id" TEXT NOT NULL,
  "paymentId" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "amount" DECIMAL(18, 2) NOT NULL,
  "createdById" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAllocation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentAllocation_paymentId_invoiceId_key" ON "PaymentAllocation"("paymentId", "invoiceId");
CREATE INDEX "PaymentAllocation_invoiceId_idx" ON "PaymentAllocation"("invoiceId");

ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_paymentId_fkey"
  FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentAllocation"
  ADD CONSTRAINT "PaymentAllocation_invoiceId_fkey"
  FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 存量已入账单票回款回填为对应整笔分摊；仅未软删 CONFIRMED/RECONCILED 且 invoiceId 非空的行。
-- id 使用确定值 'pa_' || payment.id，ON CONFLICT DO NOTHING 同时防 PK 与 (paymentId, invoiceId) 重复，重跑安全。
INSERT INTO "PaymentAllocation" ("id", "paymentId", "invoiceId", "amount", "createdById", "createdAt", "updatedAt")
SELECT
  'pa_' || pay."id",
  pay."id",
  pay."invoiceId",
  pay."amount",
  pay."recorderUserId",
  COALESCE(pay."reconciledAt", pay."receivedAt"),
  NOW()
FROM "Payment" pay
WHERE pay."status" IN ('CONFIRMED', 'RECONCILED')
  AND pay."invoiceId" IS NOT NULL
  AND pay."deletedAt" IS NULL
ON CONFLICT DO NOTHING;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "PaymentAllocation" TO qt_app;
  END IF;
END $$;

COMMIT;
