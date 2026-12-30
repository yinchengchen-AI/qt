#!/usr/bin/env tsx
/**
 * 维护 5 个内置角色 (ADMIN/SALES/FINANCE/OPS/EXPERT) + id="system" 的占位 user。
 *
 * 两种模式:
 * 1) 默认手动模式 (不带参数, 如 npm run seed-roles):
 *    把内置角色的 name/description/permissions 重置为 lib/shared/permissions 的 ROLE_PERMISSIONS,
 *    供运维在明确要恢复代码默认矩阵时手动执行; 缺失角色仍按默认矩阵创建。
 * 2) 部署保留模式 (--preserve-permissions, scripts/prod/deploy.sh 使用):
 *    只补缺内置角色与 system 占位 user, 对已存在内置角色仅确保 isSystem=true,
 *    绝不覆盖 DB 中已有的 permissions/name/description (DB Role.permissions 是运行时真源, 角色页可直接改;
 *    代码矩阵新增默认权限通过数据库迁移幂等合并到 Role.permissions)。
 *
 * 用法:
 *   pnpm seed-roles
 *   pnpm seed-roles -- --preserve-permissions
 *   npx tsx scripts/shared/seed-roles.ts --preserve-permissions
 */
import { randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import { prisma } from "@/server/db/prisma";
import { ROLE_PERMISSIONS } from "@/lib/shared/permissions";

const ROLE_DEFS = [
  { code: "ADMIN",   name: "管理员",   description: "系统管理员" },
  { code: "SALES",   name: "业务人员", description: "负责客户/合同/项目推进" },
  { code: "FINANCE", name: "财务人员", description: "负责开票/回款/对账" },
  { code: "OPS",     name: "行政人员", description: "基础信息维护" },
  { code: "EXPERT",  name: "技术专家", description: "承担现场勘查、报告撰写等专业工作" }
] as const;

async function main(): Promise<void> {
  const preservePermissions = process.argv.includes("--preserve-permissions");
  if (preservePermissions) {
    console.log("[seed-roles] --preserve-permissions: 已存在的内置角色保留 DB permissions/name/description 不覆盖");
  }
  for (const r of ROLE_DEFS) {
    const role = await prisma.role.upsert({
      where: { code: r.code },
      update: preservePermissions
        ? { isSystem: true }
        : { name: r.name, description: r.description, permissions: ROLE_PERMISSIONS[r.code] as unknown as object, isSystem: true },
      create: {
        code: r.code,
        name: r.name,
        description: r.description,
        permissions: ROLE_PERMISSIONS[r.code] as unknown as object,
        isSystem: true
      }
    });
    console.log(`[OK] upsert role: ${role.code} (${role.name})  id=${role.id}${preservePermissions ? " (permissions preserved)" : ""}`);
  }

  // System actor: 状态机自动转换/定时任务 等"非人"行为共用 id="system" 的占位 user
  // 见 lib/shared/system.ts SYSTEM_USER_ID;不可登录(isSystem=true 拦在 authorize,密码永不匹配)
  // passwordHash 用 bcrypt(crypto.randomBytes(32)) 一次性随机生成, 杜绝固定占位字符串:
  //   - 旧固定 $2b$10$ZZZ... 在某些 bcrypt 实现里会抛异常或比对结果不稳定
  //   - 随机串永远不会和真实密码撞, 永远不能"侥幸"登入
  const SYSTEM_USER_ID = "system";
  const SYSTEM_USER_PASSWORD_HASH = bcrypt.hashSync(randomBytes(32), 12);
  const adminRole = await prisma.role.findUnique({ where: { code: "ADMIN" } });
  if (!adminRole) throw new Error("ADMIN role not seeded; cannot create system user");
  const sys = await prisma.user.upsert({
    where: { id: SYSTEM_USER_ID },
    update: { isSystem: true, name: "System", email: "system@internal.local", roleId: adminRole.id },
    create: {
      id: SYSTEM_USER_ID,
      employeeNo: "SYSTEM",
      name: "System",
      email: "system@internal.local",
      passwordHash: SYSTEM_USER_PASSWORD_HASH,
      roleId: adminRole.id,
      status: "ACTIVE",
      isSystem: true
    }
  });
  console.log(`[OK] upsert system user: id=${sys.id}  isSystem=${sys.isSystem}`);

  console.log(`\n[OK] ${ROLE_DEFS.length} roles + system user seeded. Now you can run \`pnpm create-admin\`.`);
}

main()
  .catch((e) => {
    console.error("FAILED:", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
