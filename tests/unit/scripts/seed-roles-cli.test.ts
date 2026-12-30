import { spawnSync } from 'node:child_process';
import { Prisma } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { ROLE_PERMISSIONS } from '@/lib/shared/permissions';
import { prisma } from '@/server/db/prisma';

type RoleSnapshot = {
  name: string;
  description: string | null;
  permissions: Prisma.JsonValue;
  isSystem: boolean;
};

const ROLE_SELECT = {
  name: true,
  description: true,
  permissions: true,
  isSystem: true,
} as const;

function assertIsolatedTestDatabase(): void {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    throw new Error('seed-roles CLI 测试拒绝执行：DATABASE_URL 未设置');
  }
  const pathname = new URL(rawUrl).pathname;
  if (pathname !== '/qt_biz_ci_test') {
    throw new Error(`seed-roles CLI 测试拒绝执行：DATABASE_URL 必须指向 /qt_biz_ci_test，当前为 ${pathname}`);
  }
}

assertIsolatedTestDatabase();

let salesSnapshot: RoleSnapshot | null = null;

async function restoreSalesSnapshot(): Promise<void> {
  if (!salesSnapshot) return;
  await prisma.role.update({
    where: { code: 'SALES' },
    data: {
      name: salesSnapshot.name,
      description: salesSnapshot.description,
      permissions: salesSnapshot.permissions as Prisma.InputJsonValue,
      isSystem: salesSnapshot.isSystem,
    },
  });
  const restored = await prisma.role.findUniqueOrThrow({
    where: { code: 'SALES' },
    select: ROLE_SELECT,
  });
  expect(restored).toEqual(salesSnapshot);
}

function runSeedRolesCli(extraArgs: string[]): { stdout: string; stderr: string } {
  assertIsolatedTestDatabase();
  const result = spawnSync('npx', ['tsx', 'scripts/shared/seed-roles.ts', ...extraArgs], {
    cwd: process.cwd(),
    env: process.env,
    encoding: 'utf8',
    timeout: 120_000,
  });
  expect(
    result.status,
    `seed-roles CLI 退出码非 0 (args=${extraArgs.join(' ') || '<none>'})\nerror=${result.error?.message ?? ''}\nstdout=\n${result.stdout ?? ''}\nstderr=\n${result.stderr ?? ''}`,
  ).toBe(0);
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('seed-roles CLI 权限保留与手动重置契约', () => {
  it('--preserve-permissions 保留已有角色 DB 权限/名称/描述，默认模式仍重置回代码矩阵', async () => {
    assertIsolatedTestDatabase();
    expect(new URL(process.env.DATABASE_URL!).pathname).toBe('/qt_biz_ci_test');

    salesSnapshot = await prisma.role.findUniqueOrThrow({
      where: { code: 'SALES' },
      select: ROLE_SELECT,
    });
    expect(salesSnapshot).not.toBeNull();

    const sentinelPermissions: Prisma.InputJsonValue = [
      { resource: 'AI_USAGE', actions: ['READ'] },
    ];

    try {
      await prisma.role.update({
        where: { code: 'SALES' },
        data: {
          name: '哨兵业务角色名',
          description: '哨兵描述-部署不应覆盖',
          permissions: sentinelPermissions,
        },
      });

      runSeedRolesCli(['--preserve-permissions']);
      const afterPreserve = await prisma.role.findUniqueOrThrow({
        where: { code: 'SALES' },
        select: ROLE_SELECT,
      });
      expect(afterPreserve.permissions).toEqual(sentinelPermissions);
      expect(afterPreserve.name).toBe('哨兵业务角色名');
      expect(afterPreserve.description).toBe('哨兵描述-部署不应覆盖');
      expect(afterPreserve.isSystem).toBe(true);

      runSeedRolesCli([]);
      const afterDefaultReset = await prisma.role.findUniqueOrThrow({
        where: { code: 'SALES' },
        select: ROLE_SELECT,
      });
      expect(afterDefaultReset.permissions).toEqual(ROLE_PERMISSIONS.SALES);
      expect(afterDefaultReset.name).toBe('业务人员');
      expect(afterDefaultReset.description).toBe('负责客户/合同/项目推进');
      const resetResources = Array.isArray(afterDefaultReset.permissions)
        ? (afterDefaultReset.permissions as Array<{ resource?: string }>).map((p) => p.resource)
        : [];
      expect(resetResources).not.toContain('AI_USAGE');
    } finally {
      await restoreSalesSnapshot();
    }
  }, 180_000);

  afterAll(async () => {
    await restoreSalesSnapshot();
  });
});
