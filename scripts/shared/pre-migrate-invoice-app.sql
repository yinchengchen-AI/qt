-- Pre-migration guard for 202612311302 (existing applied migration SQL stays immutable).
-- Runs before prisma migrate deploy from wrappers. Acts ONLY while Invoice exists and
-- constraint Invoice_applicationNo_key has NOT been created yet.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
BEGIN
  IF to_regclass('public."Invoice"') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conname = 'Invoice_applicationNo_key'
         AND conrelid = 'public."Invoice"'::regclass
     ) THEN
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
  END IF;
END $$;
COMMIT;
