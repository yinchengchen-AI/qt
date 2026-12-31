-- Fix: 回填 MessageArchive 表的 qt_app 权限（幂等）
--
-- 背景: 20260801132739_message_archive 迁移只 CREATE TABLE MessageArchive (owner = qitai),
--       漏了 GRANT 给 qt_app（BYPASSRLS 的应用运行时用户，不旁路表级权限），
--       导致生产每小时消息归档与管理端消息归档查询报 42501 permission denied。
--       不改已提交历史迁移，通过新迁移幂等补齐（GRANT 重复执行无副作用）。
--       本迁移只补表级 GRANT，不修改表结构、数据或业务角色权限矩阵。

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qt_app') THEN
    GRANT ALL ON TABLE "MessageArchive" TO qt_app;
  END IF;
END $$;

COMMIT;
