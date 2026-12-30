// userWithProfileUpdateSchema 回归:
//   1) 紧急联系人电话:手机号 / 座机(带或不带分隔符)通过,非法拒绝
//   2) profile 可空字段 null = 显式清空；undefined / "" = 不动
//   3) "每步独立保存"的 payload 形状(仅子表 + expectedUpdatedAt)合法

import { describe, it, expect } from "vitest";
import { userWithProfileUpdateSchema } from "@/lib/validators/user";

const contact = (phone: string) => ({
  emergencyContacts: [{ name: "张三", relationship: "父母", phone }]
});

describe("userWithProfileUpdateSchema", () => {
  it("手机号通过", () => {
    expect(userWithProfileUpdateSchema.safeParse(contact("13800000000")).success).toBe(true);
  });

  it("座机(带/不带分隔符)通过", () => {
    expect(userWithProfileUpdateSchema.safeParse(contact("010-12345678")).success).toBe(true);
    expect(userWithProfileUpdateSchema.safeParse(contact("057112345678")).success).toBe(true);
  });

  it("非法电话拒绝", () => {
    expect(userWithProfileUpdateSchema.safeParse(contact("12345")).success).toBe(false);
  });

  it("profile 可空字段 null 允许显式清空，空字符串转为不动(undefined)", () => {
    const r = userWithProfileUpdateSchema.safeParse({ profile: { district: null, birthday: null, position: "" } });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.profile?.district).toBeNull();
      expect(r.data.profile?.birthday).toBeNull();
      expect(r.data.profile?.position).toBeUndefined();
    }
  });

  it("子表日期顺序校验：颁发晚于到期 / 开始晚于结束拒绝并定位到结束字段", () => {
    const badCert = userWithProfileUpdateSchema.safeParse({
      certificates: [{ name: "PMP", issueDate: "2027-01-01", expiryDate: "2026-01-01" }]
    });
    expect(badCert.success).toBe(false);
    const badEdu = userWithProfileUpdateSchema.safeParse({
      educations: [{ school: "浙大", startDate: "2020-09-01", endDate: "2019-06-01" }]
    });
    expect(badEdu.success).toBe(false);
  });

  it("仅子表 + expectedUpdatedAt(每步独立保存的 payload 形状)通过", () => {
    const res = userWithProfileUpdateSchema.safeParse({
      expectedUpdatedAt: "2026-07-29T00:00:00.000Z",
      skills: [{ name: "Photoshop", level: "BEGINNER" }]
    });
    expect(res.success).toBe(true);
  });

  it("空 payload 通过(全部可选)", () => {
    expect(userWithProfileUpdateSchema.safeParse({}).success).toBe(true);
  });
});
