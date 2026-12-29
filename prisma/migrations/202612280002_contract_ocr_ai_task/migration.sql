-- 合同原件 OCR 本地缓存与 DeepSeek 异步任务表
-- 新表必须显式 GRANT 给 qt_app (BYPASSRLS 不旁路表级权限)。

BEGIN;

CREATE TABLE IF NOT EXISTS "ContractOcrResult" (
  "id"              TEXT NOT NULL,
  "attachmentId"    TEXT NOT NULL,
  "sha256"          TEXT NOT NULL,
  "textSha256"      TEXT NOT NULL,
  "mimeType"        TEXT NOT NULL,
  "purpose"         TEXT NOT NULL DEFAULT 'text_recognition',
  "pipelineVersion" TEXT NOT NULL DEFAULT 'ocr-text-v1',
  "pageCount"       INTEGER NOT NULL,
  "pages"           JSONB NOT NULL,
  "createdAt"       TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ContractOcrResult_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ContractOcrResult_attachmentId_fkey"
    FOREIGN KEY ("attachmentId") REFERENCES "Attachment"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ContractOcrResult_attachmentId_sha256_purpose_pipelineVersion_key"
  ON "ContractOcrResult"("attachmentId", "sha256", "purpose", "pipelineVersion");
CREATE INDEX IF NOT EXISTS "ContractOcrResult_textSha256_idx"
  ON "ContractOcrResult"("textSha256");

CREATE TABLE IF NOT EXISTS "AiTask" (
  "id"               TEXT NOT NULL,
  "kind"             TEXT NOT NULL,
  "status"           TEXT NOT NULL DEFAULT 'PENDING',
  "stage"            TEXT,
  "dedupeKey"        TEXT,
  "inputFingerprint" TEXT NOT NULL,
  "cacheScope"       TEXT NOT NULL,
  "requestedById"    TEXT NOT NULL,
  "entityType"       TEXT,
  "entityId"         TEXT,
  "attachmentId"     TEXT,
  "mode"             TEXT,
  "options"          JSONB,
  "result"           JSONB,
  "outcome"          JSONB,
  "usageLogId"       TEXT,
  "errorCode"        TEXT,
  "errorMessage"     TEXT,
  "attemptCount"     INTEGER NOT NULL DEFAULT 0,
  "maxAttempts"      INTEGER NOT NULL DEFAULT 2,
  "runAfter"         TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseUntil"       TIMESTAMPTZ(6),
  "startedAt"        TIMESTAMPTZ(6),
  "finishedAt"       TIMESTAMPTZ(6),
  "createdAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiTask_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AiTask_dedupeKey_key" ON "AiTask"("dedupeKey");
CREATE INDEX IF NOT EXISTS "AiTask_status_runAfter_idx" ON "AiTask"("status", "runAfter");
CREATE INDEX IF NOT EXISTS "AiTask_leaseUntil_idx" ON "AiTask"("leaseUntil");
CREATE INDEX IF NOT EXISTS "AiTask_requestedById_createdAt_idx" ON "AiTask"("requestedById", "createdAt");
CREATE INDEX IF NOT EXISTS "AiTask_kind_entityType_entityId_inputFingerprint_idx"
  ON "AiTask"("kind", "entityType", "entityId", "inputFingerprint");

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "ContractOcrResult" TO qt_app;
    GRANT ALL ON TABLE "AiTask" TO qt_app;
  END IF;
END $$;

COMMIT;
