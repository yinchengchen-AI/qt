BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "confirmedAt" TIMESTAMPTZ(6);

COMMENT ON COLUMN "Payment"."confirmedAt" IS 'First paid confirmation time; paid history uses COALESCE(confirmedAt, receivedAt). Legacy backfill is approximate: reconciledAt preferred for RECONCILED, receivedAt for CONFIRMED.';

UPDATE "Payment"
SET "confirmedAt" = COALESCE("reconciledAt", "receivedAt")
WHERE "confirmedAt" IS NULL
  AND "status" IN ('CONFIRMED', 'RECONCILED');

CREATE INDEX IF NOT EXISTS "Payment_status_confirmedAt_idx"
ON "Payment"("status", "confirmedAt");

COMMIT;
