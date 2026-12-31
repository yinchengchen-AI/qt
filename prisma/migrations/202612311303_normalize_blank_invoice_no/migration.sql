-- 清洗历史空串正式发票号: legacy 数据里 invoiceNo = '' / 纯空格的行,
-- 会永远占住 202612311302 建的 WHERE "invoiceNo" IS NOT NULL 部分唯一索引的一个槽位,
-- 且语义上等同"未开正式号"。统一归一为 NULL (部分唯一索引不约束 NULL, 互不影响)。
-- 幂等: 重复执行无影响; 不改 202612311302 已应用 SQL。
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE "Invoice" SET "invoiceNo" = NULL WHERE "invoiceNo" IS NOT NULL AND BTRIM("invoiceNo") = '';
COMMIT;
