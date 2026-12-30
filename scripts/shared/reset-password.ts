#!/usr/bin/env tsx
/**
 * 重置任意用户的密码 (按 employeeNo 或 id)。
 * 用法:
 *   pnpm reset-password --employeeNo admin                       # 自动生成 20 字符强密码
 *   pnpm reset-password --employeeNo admin --password 'xxx'    # 显式指定
 *   pnpm reset-password --id <cuid> --password 'xxx'
 *
 * 适用: 用户忘记密码 / 密码重置 modal 复制失败等场景 (不依赖 web UI, 救火用)。
 */
import { prisma } from "@/server/db/prisma";
import bcrypt from "bcrypt";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { passwordSchema } from "@/lib/validators/password";

type Args = {
  id?: string;
  employeeNo?: string;
  password?: string;
};

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    switch (a) {
      case "--id":          out.id = argv[++i]; break;
      case "--employeeNo":  out.employeeNo = argv[++i]; break;
      case "--password":    out.password = argv[++i]; break;
      case "-h": case "--help":
        console.log("Usage: pnpm reset-password --employeeNo <id> [--password <pwd>]");
        console.log("       pnpm reset-password --id <cuid> [--password <pwd>]");
        process.exit(0);
      default:
        if (a.startsWith("--")) {
          console.error(`Unknown flag: ${a}`);
          process.exit(2);
        }
    }
  }
  return out;
}

async function promptPassword(): Promise<string> {
  if (!input.isTTY) {
    console.error("No --password and stdin is not a TTY. Pass --password or RESET_PASSWORD env.");
    process.exit(2);
  }
  const rl = readline.createInterface({ input, output });
  try {
    return await rl.question("New password (>=8 chars): ");
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.id && !args.employeeNo) {
    console.error("Missing --id or --employeeNo");
    process.exit(2);
  }

  // Resolve target user
  const user = await prisma.user.findFirst({
    where: {
      ...(args.id ? { id: args.id } : { employeeNo: args.employeeNo }),
      deletedAt: null
    },
    select: { id: true, employeeNo: true, name: true, email: true, status: true, deletedAt: true }
  });
  if (!user) {
    console.error(`User not found: ${args.id ?? args.employeeNo}`);
    process.exit(1);
  }
  if (user.status !== "ACTIVE") {
    console.error(`User not ACTIVE: ${user.employeeNo} status=${user.status}`);
    process.exit(1);
  }

  // Resolve password
  let pwd = args.password ?? process.env.RESET_PASSWORD;
  if (!pwd) pwd = await promptPassword();
  const parsedPassword = passwordSchema.safeParse(pwd);
  if (!parsedPassword.success) {
    console.error(parsedPassword.error.issues[0]?.message ?? "Password format invalid.");
    process.exit(2);
  }

  const passwordHash = await bcrypt.hash(pwd, 12);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        mustChangePassword: true,
        failedLoginCount: 0,
        lockedUntil: null,
        lastFailedLoginAt: null,
        sessionVersion: { increment: 1 }
      }
    });
    await tx.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() }
    });
  });

  console.log(JSON.stringify({
    ok: true,
    user: { id: user.id, employeeNo: user.employeeNo, name: user.name, email: user.email }
  }, null, 2));
  console.log(`\n[OK] ${user.employeeNo} (${user.name}) 密码已重置为上面的 ${pwd.length} 字符值。`);
  console.log(`     已踢出该账号所有旧会话，请转交本人并在首次登录后立即修改密码。`);
}

main()
  .catch((e) => {
    console.error("FAILED:", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
