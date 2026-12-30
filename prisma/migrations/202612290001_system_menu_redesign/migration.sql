-- 系统菜单重构 Batch 1:
-- 拆为 3 段短事务并设置 5s lock_timeout, 避免跨步骤持有锁形成 AB-BA 死锁或长时间冻结锁队列:
--   Tx1: 仅新增 SystemConfig / JobRun / AiUsageDailyStat / ArchiveBatch 四张基础表、表内索引与 GRANT (不碰旧表)
--   Tx2: 单独建 OperationLog (entity, action, at) 索引并立即提交释放 SHARE 锁
--   Tx3: 先订正 Auth 日志 status、再幂等补齐 Role.permissions, 最后对 Customer 重建部分唯一索引后立即提交

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "SystemConfig" (
  "key"         VARCHAR(120) NOT NULL,
  "value"       JSONB NOT NULL,
  "updatedById" TEXT,
  "createdAt"   TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SystemConfig_pkey" PRIMARY KEY ("key")
);

GRANT ALL ON TABLE "SystemConfig" TO qt_app;

CREATE TABLE IF NOT EXISTS "JobRun" (
  "id"            TEXT NOT NULL,
  "jobName"       VARCHAR(64) NOT NULL,
  "batchId"       VARCHAR(64),
  "triggerType"   VARCHAR(16) NOT NULL,
  "triggeredById" TEXT,
  "status"        VARCHAR(16) NOT NULL,
  "startedAt"     TIMESTAMP(6) WITH TIME ZONE NOT NULL,
  "finishedAt"    TIMESTAMP(6) WITH TIME ZONE,
  "durationMs"    INTEGER,
  "scanned"       INTEGER NOT NULL DEFAULT 0,
  "created"       INTEGER NOT NULL DEFAULT 0,
  "updated"       INTEGER NOT NULL DEFAULT 0,
  "summary"       JSONB,
  "errorMessage"  VARCHAR(2000),
  CONSTRAINT "JobRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "JobRun_jobName_startedAt_idx" ON "JobRun" ("jobName", "startedAt");
CREATE INDEX IF NOT EXISTS "JobRun_status_startedAt_idx" ON "JobRun" ("status", "startedAt");
CREATE INDEX IF NOT EXISTS "JobRun_batchId_idx" ON "JobRun" ("batchId");
CREATE UNIQUE INDEX IF NOT EXISTS "JobRun_one_running_per_job" ON "JobRun" ("jobName") WHERE "status" = 'RUNNING';

GRANT ALL ON TABLE "JobRun" TO qt_app;

CREATE TABLE IF NOT EXISTS "AiUsageDailyStat" (
  "id"                   TEXT NOT NULL,
  "date"                 VARCHAR(10) NOT NULL,
  "feature"              VARCHAR(64) NOT NULL,
  "model"                VARCHAR(64) NOT NULL,
  "userId"               TEXT NOT NULL,
  "callCount"            INTEGER NOT NULL DEFAULT 0,
  "successCount"         INTEGER NOT NULL DEFAULT 0,
  "cacheHitCount"        INTEGER NOT NULL DEFAULT 0,
  "promptTokens"         INTEGER NOT NULL DEFAULT 0,
  "completionTokens"     INTEGER NOT NULL DEFAULT 0,
  "reasoningTokens"      INTEGER NOT NULL DEFAULT 0,
  "promptCacheHitTokens" INTEGER NOT NULL DEFAULT 0,
  "billedPages"          INTEGER NOT NULL DEFAULT 0,
  "nonCacheCount"        INTEGER NOT NULL DEFAULT 0,
  "nonCacheSuccessCount" INTEGER NOT NULL DEFAULT 0,
  "costEstimate"         NUMERIC(14,6) NOT NULL DEFAULT 0,
  "latencySumMs"         INTEGER NOT NULL DEFAULT 0,
  "helpfulCount"         INTEGER NOT NULL DEFAULT 0,
  "inaccurateCount"      INTEGER NOT NULL DEFAULT 0,
  "createdAt"            TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AiUsageDailyStat_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AiUsageDailyStat_date_feature_model_userId_key"
  ON "AiUsageDailyStat" ("date", "feature", "model", "userId");
CREATE INDEX IF NOT EXISTS "AiUsageDailyStat_userId_date_idx" ON "AiUsageDailyStat" ("userId", "date");

GRANT ALL ON TABLE "AiUsageDailyStat" TO qt_app;

CREATE TABLE IF NOT EXISTS "ArchiveBatch" (
  "id"            TEXT NOT NULL,
  "fromAt"        TIMESTAMP(6) WITH TIME ZONE NOT NULL,
  "toAt"          TIMESTAMP(6) WITH TIME ZONE NOT NULL,
  "recordCount"   INTEGER NOT NULL,
  "fileSize"      INTEGER NOT NULL,
  "bucket"        VARCHAR(128) NOT NULL,
  "objectKey"     VARCHAR(500) NOT NULL,
  "sha256"        VARCHAR(64),
  "triggeredById" TEXT,
  "jobRunId"      TEXT,
  "createdAt"     TIMESTAMP(6) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ArchiveBatch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ArchiveBatch_createdAt_idx" ON "ArchiveBatch" ("createdAt");

GRANT ALL ON TABLE "ArchiveBatch" TO qt_app;

COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS "OperationLog_entity_action_at_idx" ON "OperationLog" ("entity", "action", "at");

COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

UPDATE "OperationLog" SET "status" = 'FAILURE' WHERE "entity" = 'Auth' AND "action" IN ('LOGIN_FAIL','LOGIN_LOCKED','LOGIN_RATE_LIMITED','PASSWORD_RESET_INVALID') AND "status" = 'SUCCESS';

DO $$
DECLARE
  role_rec RECORD;
  item_rec RECORD;
  act_rec RECORD;
  entry JSONB;
  merged JSONB;
  additions JSONB;
  out_elem JSONB;
  acts JSONB;
  act TEXT;
  res TEXT;
  found_idx INT;
  i INT;
BEGIN
  FOR role_rec IN
    SELECT "id", "code", "permissions"
    FROM "Role"
    WHERE jsonb_typeof("permissions") = 'array'
  LOOP
    IF role_rec."code" = 'ADMIN' THEN
      additions := '[{"resource":"SYSTEM_OPS","actions":["READ","CREATE","UPDATE","DELETE"]},{"resource":"SYSTEM_CONFIG","actions":["READ","CREATE","UPDATE","DELETE","EXPORT"]},{"resource":"SYSTEM_DATA","actions":["READ","CREATE","UPDATE","DELETE"]},{"resource":"AI_USAGE","actions":["READ","CREATE","UPDATE","DELETE","EXPORT"]}]'::jsonb;
    ELSE
      additions := '[]'::jsonb;
      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(role_rec."permissions") AS d(elem)
        WHERE elem->>'resource' = 'DICTIONARY'
          AND jsonb_typeof(elem->'actions') = 'array'
          AND (elem->'actions' ? 'CREATE' OR elem->'actions' ? 'UPDATE')
      ) THEN
        additions := additions || '[{"resource":"SYSTEM_CONFIG","actions":["READ","CREATE","UPDATE","DELETE"]}]'::jsonb;
      END IF;

      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(role_rec."permissions") AS o(elem)
        WHERE elem->>'resource' = 'OPERATION_LOG'
          AND jsonb_typeof(elem->'actions') = 'array'
          AND elem->'actions' ? 'READ'
      ) THEN
        additions := additions || '[{"resource":"AI_USAGE","actions":["READ"]}]'::jsonb;
      END IF;
    END IF;

    -- 保持原权限资源顺序, 追加新资源; 同 resource 合并 actions 去重, 重复执行结果不变
    merged := '[]'::jsonb;
    FOR item_rec IN
      SELECT elem AS val FROM jsonb_array_elements(role_rec."permissions") AS src(elem)
      UNION ALL
      SELECT elem AS val FROM jsonb_array_elements(additions) AS add_src(elem)
    LOOP
      entry := item_rec.val;
      res := entry->>'resource';
      IF res IS NULL OR res = '' THEN
        CONTINUE;
      END IF;

      acts := '[]'::jsonb;
      IF jsonb_typeof(entry->'actions') = 'array' THEN
        FOR act_rec IN SELECT jsonb_array_elements_text(entry->'actions') AS val LOOP
          act := act_rec.val;
          IF NOT (acts ? act) THEN
            acts := acts || to_jsonb(act);
          END IF;
        END LOOP;
      END IF;

      found_idx := NULL;
      FOR i IN 0 .. jsonb_array_length(merged) - 1 LOOP
        IF (merged->i)->>'resource' = res THEN
          found_idx := i;
          EXIT;
        END IF;
      END LOOP;

      IF found_idx IS NULL THEN
        merged := merged || jsonb_build_array(jsonb_set(entry, '{actions}', acts, true));
      ELSE
        out_elem := merged->found_idx;
        IF jsonb_typeof(out_elem->'actions') = 'array' THEN
          FOR act_rec IN SELECT jsonb_array_elements_text(acts) AS val LOOP
            act := act_rec.val;
            IF NOT ((out_elem->'actions') ? act) THEN
              out_elem := jsonb_set(out_elem, '{actions}', (out_elem->'actions') || to_jsonb(act));
            END IF;
          END LOOP;
        ELSE
          out_elem := jsonb_set(out_elem, '{actions}', acts, true);
        END IF;
        merged := jsonb_set(merged, ARRAY[found_idx::text], out_elem);
      END IF;
    END LOOP;

    IF merged IS DISTINCT FROM role_rec."permissions" THEN
      UPDATE "Role"
      SET "permissions" = merged,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = role_rec."id";
    END IF;
  END LOOP;
END $$;

ALTER TABLE "Customer" DROP CONSTRAINT IF EXISTS "Customer_unifiedSocialCreditCode_key";
DROP INDEX IF EXISTS "Customer_unifiedSocialCreditCode_key";
CREATE UNIQUE INDEX "Customer_unifiedSocialCreditCode_key" ON "Customer" ("unifiedSocialCreditCode") WHERE "unifiedSocialCreditCode" IS NOT NULL AND "deletedAt" IS NULL;

COMMIT;
