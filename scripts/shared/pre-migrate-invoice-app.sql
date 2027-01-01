-- Pre-migration guard for 202612311302 (existing applied migration SQL stays immutable).
-- Runs before prisma migrate deploy from wrappers. Safe on:
--   1) a completely empty DB before "Invoice" exists (early RETURN before any SQL referencing Invoice);
--   2) a DB where 1302 is already applied (constraint exists -> early RETURN, pure no-op);
--   3) a legacy DB before 1302 with duplicate BTRIM(invoiceNo) groups (pre-fills only rn > 1 losers
--      with unique 'APP-' || id; 1302 then fills remaining NULL rows itself).
-- Never cast literal '...'::regclass in a WHERE clause (planner constant folding fails on missing table).
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
  inv_reg oid;
BEGIN
  SELECT to_regclass('public."Invoice"')::oid INTO inv_reg;
  IF inv_reg IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Invoice_applicationNo_key'
      AND conrelid = inv_reg
  ) THEN
    RETURN;
  END IF;

  ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "applicationNo" TEXT;

  WITH ranked AS (
    SELECT "id",
           ROW_NUMBER() OVER (PARTITION BY BTRIM("invoiceNo") ORDER BY "id") AS rn
    FROM "Invoice"
    WHERE "applicationNo" IS NULL
      AND "invoiceNo" IS NOT NULL
      AND BTRIM("invoiceNo") <> ''
  )
  UPDATE "Invoice" i
  SET "applicationNo" = 'APP-' || i."id"
  FROM ranked r
  WHERE i."id" = r.id AND r.rn > 1;
END $$;
COMMIT;
