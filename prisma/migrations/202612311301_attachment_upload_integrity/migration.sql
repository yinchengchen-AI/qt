-- 附件上传完整性：区分 presign 建单时间与实际 PUT 完成时间。
-- 存量行回填为原 uploadedAt 保持兼容；新 presign 行显式写 NULL，代理 PUT 成功后才写入完成时间。

BEGIN;

ALTER TABLE "Attachment" ADD COLUMN IF NOT EXISTS "uploadCompletedAt" TIMESTAMPTZ(6);

UPDATE "Attachment"
SET "uploadCompletedAt" = "uploadedAt"
WHERE "uploadCompletedAt" IS NULL;

COMMIT;
