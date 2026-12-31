// Task 1 (2A): 客户开票资料 6 字段行为回归
//   (invoiceTitle / invoiceTaxNo / invoiceBankName / invoiceBankAccount / invoiceAddress / invoicePhone)
//
// 覆盖:
//   1) 创建写入 6 字段, getCustomer 显式 select 透出
//   2) 创建传空串 → 归一 null
//   3) 更新: 子集修改生效, 未传字段保持原值, 空串清空为 null
//   4) validator 长度上限
//
// DB 不可达时整组 skip. 数据带唯一 TAG 前缀, 跑完自清理.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/prisma";
import type { SessionUser } from "@/lib/types/session";
import { createCustomer, updateCustomer, getCustomer } from "@/server/services/customer";
import { customerCreateSchema } from "@/lib/validators/customer";

let dbReachable = false;
const TAG = `TEST-CUST-INVPROF-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let adminUser: { id: string; employeeNo: string; name: string; email: string; roleCode: "ADMIN" } | null = null;
const createdCustomerIds: string[] = [];

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbReachable = true;
  } catch {
    dbReachable = false;
    return;
  }
  const adminRow = await prisma.user.findFirst({
    where: { role: { code: "ADMIN" }, deletedAt: null },
    select: { id: true, employeeNo: true, name: true, email: true }
  });
  if (!adminRow) return;
  adminUser = { id: adminRow.id, employeeNo: adminRow.employeeNo, name: adminRow.name, email: adminRow.email, roleCode: "ADMIN" };
});

afterAll(async () => {
  if (!dbReachable) return;
  try {
    if (createdCustomerIds.length > 0) {
      await prisma.customer.deleteMany({ where: { id: { in: createdCustomerIds } } });
    }
  } catch {
    // ignore
  }
  await prisma.$disconnect();
});

const guard = (fn: () => Promise<void>) => async () => {
  if (!dbReachable || !adminUser) return;
  await fn();
};

const buildAdmin = (): SessionUser => {
  if (!adminUser) throw new Error("admin not bootstrapped");
  return { id: adminUser.id, employeeNo: adminUser.employeeNo, name: adminUser.name, email: adminUser.email, roleCode: "ADMIN", permissions: [] };
};

type CreateArgs = Parameters<typeof createCustomer>[1];
type UpdateArgs = Parameters<typeof updateCustomer>[2];

const PROFILE_FIELDS = [
  "invoiceTitle",
  "invoiceTaxNo",
  "invoiceBankName",
  "invoiceBankAccount",
  "invoiceAddress",
  "invoicePhone"
] as const;

/** 迁移/generate 前 Customer 类型尚无开票资料字段, 用窄断言读 (RED 期返回 undefined) */
const profileOf = (v: unknown): Record<string, unknown> => (v ?? {}) as Record<string, unknown>;

const baseCustomer = (suffix: string, overrides: Record<string, unknown> = {}): CreateArgs =>
  ({
    name: `${TAG}-${suffix}`,
    customerType: "ENTERPRISE",
    province: "浙江省",
    city: "杭州市",
    contactPhone: "13800000000",
    ...overrides
  }) as unknown as CreateArgs;

describe("客户开票资料 6 字段", () => {
  it("创建写入全部 6 字段, getCustomer 可读回", guard(async () => {
    const c = await createCustomer(buildAdmin(), baseCustomer("full", {
      invoiceTitle: `${TAG}-开票抬头`,
      invoiceTaxNo: "91330000123456789X",
      invoiceBankName: "中国工商银行杭州分行",
      invoiceBankAccount: "1202024409900123456",
      invoiceAddress: "杭州市西湖区文三路 100 号",
      invoicePhone: "0571-88888888"
    }));
    createdCustomerIds.push(c.id);

    const got = profileOf(await getCustomer(buildAdmin(), c.id));
    expect(got.invoiceTitle).toBe(`${TAG}-开票抬头`);
    expect(got.invoiceTaxNo).toBe("91330000123456789X");
    expect(got.invoiceBankName).toBe("中国工商银行杭州分行");
    expect(got.invoiceBankAccount).toBe("1202024409900123456");
    expect(got.invoiceAddress).toBe("杭州市西湖区文三路 100 号");
    expect(got.invoicePhone).toBe("0571-88888888");
  }));

  it("创建传空串 → 归一 null", guard(async () => {
    const c = await createCustomer(buildAdmin(), baseCustomer("empty", {
      invoiceTitle: "",
      invoiceTaxNo: "",
      invoiceBankName: "",
      invoiceBankAccount: "",
      invoiceAddress: "",
      invoicePhone: ""
    }));
    createdCustomerIds.push(c.id);
    const row = await prisma.customer.findUniqueOrThrow({ where: { id: c.id } });
    const got = profileOf(row);
    for (const f of PROFILE_FIELDS) {
      expect(got[f]).toBeNull();
    }
  }));

  it("更新: 子集修改生效, 未传字段保持原值, 空串清空为 null", guard(async () => {
    const c = await createCustomer(buildAdmin(), baseCustomer("upd", {
      invoiceTitle: `${TAG}-旧抬头`,
      invoiceTaxNo: "91330000123456789X",
      invoiceBankName: "旧开户行",
      invoiceBankAccount: "1111111111111111111",
      invoiceAddress: "旧地址",
      invoicePhone: "0571-66666666"
    }));
    createdCustomerIds.push(c.id);

    // 子集更新: 只改抬头与地址, 其余字段不传应保持原值
    await updateCustomer(buildAdmin(), c.id, {
      invoiceTitle: `${TAG}-新抬头`,
      invoiceAddress: "新地址"
    } as unknown as UpdateArgs);
    let got = profileOf(await getCustomer(buildAdmin(), c.id));
    expect(got.invoiceTitle).toBe(`${TAG}-新抬头`);
    expect(got.invoiceAddress).toBe("新地址");
    expect(got.invoiceTaxNo).toBe("91330000123456789X");
    expect(got.invoiceBankName).toBe("旧开户行");
    expect(got.invoiceBankAccount).toBe("1111111111111111111");
    expect(got.invoicePhone).toBe("0571-66666666");

    // 空串清空
    await updateCustomer(buildAdmin(), c.id, {
      invoiceTaxNo: "",
      invoiceBankAccount: ""
    } as unknown as UpdateArgs);
    got = profileOf(await getCustomer(buildAdmin(), c.id));
    expect(got.invoiceTaxNo).toBeNull();
    expect(got.invoiceBankAccount).toBeNull();
    expect(got.invoiceTitle).toBe(`${TAG}-新抬头`);
  }));

  it("validator 接受合法值并拒绝超长值", () => {
    const base = {
      name: `${TAG}-zod`,
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000"
    };
    const ok = customerCreateSchema.safeParse({
      ...base,
      invoiceTitle: "抬头",
      invoiceTaxNo: "91330000123456789X",
      invoiceBankName: "开户行",
      invoiceBankAccount: "1202024409900123456",
      invoiceAddress: "地址",
      invoicePhone: "0571-88888888"
    });
    expect(ok.success).toBe(true);
    expect(customerCreateSchema.safeParse({ ...base, invoiceTitle: "x".repeat(101) }).success).toBe(false);
    expect(customerCreateSchema.safeParse({ ...base, invoiceTaxNo: "x".repeat(31) }).success).toBe(false);
    expect(customerCreateSchema.safeParse({ ...base, invoicePhone: "1".repeat(21) }).success).toBe(false);
  });
});
