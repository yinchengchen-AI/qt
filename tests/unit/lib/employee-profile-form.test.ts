import { describe, it, expect } from "vitest";
import dayjs from "dayjs";
import {
  extractProfileDtoFromResponse,
  normalizeCertificatesForSubmit,
  normalizeProfileSliceForSubmit,
  normalizeSkillsForSubmit
} from "@/lib/employee/profile-form";

describe("员工档案切片提交规范化", () => {
  it("基线为 null 的未触碰字段不发送；原本有值被清空的字段发 null", () => {
    const baseline = { probationEndDate: null, birthday: "1990-05-20T00:00:00.000Z", position: "工程师" };
    const raw = { probationEndDate: null, birthday: "", position: undefined };
    const out = normalizeProfileSliceForSubmit(raw, baseline, ["probationEndDate", "birthday", "position"]);
    expect(out).toEqual({ birthday: null, position: null });
    expect("probationEndDate" in out).toBe(false);
  });

  it("合并对象中完全不存在的 key 即使基线非空也不清空", () => {
    const out = normalizeProfileSliceForSubmit({ remark: "只改备注" }, { position: "原岗位", remark: "旧备注" }, ["position", "remark"]);
    expect(out).toEqual({ remark: "只改备注" });
  });

  it("dayjs 日期转 ISO；身份证与银行卡清洗；原本 null 输入新值正常发送", () => {
    const baseline = { birthday: null, idCard: null };
    const raw = {
      birthday: dayjs("2026-03-01"),
      idCard: " 11010119900101x237 ".slice(0, 18).toLowerCase(),
      bankAccount: "6222 0212 3456 7890"
    };
    const out = normalizeProfileSliceForSubmit(raw, baseline, ["birthday", "idCard", "bankAccount"]);
    expect(typeof out.birthday).toBe("string");
    expect(out.idCard).toBe(raw.idCard.trim().toUpperCase());
    expect(out.bankAccount).toBe("6222021234567890");
  });

  it("保存过头像后清空列表会发送 avatarAttachmentId=null", () => {
    const out = normalizeProfileSliceForSubmit(
      { avatarUpload: [] },
      { avatarAttachmentId: "att-old" },
      ["avatarAttachmentId"]
    );
    expect(out).toEqual({ avatarAttachmentId: null });
  });

  it("证书移除上传项时 attachmentId 置 null，技能缺省熟练度补中级", () => {
    const certs = normalizeCertificatesForSubmit([
      { name: "证书A", attachmentId: "att-1", attachmentUpload: [] },
      { name: "证书B", attachmentId: null, attachmentUpload: [{ response: { id: "att-2" } }] }
    ]);
    expect(certs[0]).toEqual({ name: "证书A", attachmentId: null });
    expect(certs[1]).toEqual({ name: "证书B", attachmentId: "att-2" });
    expect(normalizeSkillsForSubmit([{ name: "Excel" }])[0]!.level).toBe("INTERMEDIATE");
  });

  it("响应解包兼容 ok({data}) 双层 data 与直接 data，并拿到新 updatedAt", () => {
    const dto = { profile: { id: "p1", updatedAt: "2026-12-30T09:00:00.000Z" } };
    expect(extractProfileDtoFromResponse({ code: 0, data: { data: dto } })).toEqual(dto);
    expect(extractProfileDtoFromResponse({ code: 0, data: dto })).toEqual(dto);
    expect(extractProfileDtoFromResponse({ code: 0, data: null })).toBeNull();
  });
});
