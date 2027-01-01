BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "AnnualReviewUserState" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "reviewYear" INTEGER NOT NULL,
  "lastPromptedSessionVersion" INTEGER,
  "lastPromptedAt" TIMESTAMPTZ(6),
  "startedAt" TIMESTAMPTZ(6),
  "completedAt" TIMESTAMPTZ(6),
  "optOut" BOOLEAN NOT NULL DEFAULT false,
  "optedOutAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AnnualReviewUserState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AnnualReviewUserState_userId_reviewYear_key" ON "AnnualReviewUserState"("userId", "reviewYear");
CREATE INDEX "AnnualReviewUserState_reviewYear_idx" ON "AnnualReviewUserState"("reviewYear");

ALTER TABLE "AnnualReviewUserState"
  ADD CONSTRAINT "AnnualReviewUserState_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "AnnualReviewUserState" TO qt_app;
  END IF;
END $$;

COMMIT;
