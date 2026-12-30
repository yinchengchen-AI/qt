import { describe, it, expect } from "vitest";
import { getPasswordValidationError, passwordSchema, utf8ByteLength } from "@/lib/validators/password";
import { getUploadListValidationError, uploadListReadyRule, validateUploadFileMeta } from "@/lib/validators/upload";

describe("密码字节长度规则（bcrypt 72 字节上限）", () => {
  it("ASCII 72 字节通过、73 字节拒绝", () => {
    expect(getPasswordValidationError("a".repeat(72))).toBeNull();
    expect(getPasswordValidationError("a".repeat(73))).toBeTruthy();
    expect(passwordSchema.safeParse("a".repeat(72)).success).toBe(true);
    expect(passwordSchema.safeParse("a".repeat(73)).success).toBe(false);
  });

  it("中文按 UTF-8 字节计算：24 个汉字 72 字节通过，25 个汉字 75 字节拒绝", () => {
    expect(utf8ByteLength("汉".repeat(24))).toBe(72);
    expect(utf8ByteLength("汉".repeat(25))).toBe(75);
    expect(getPasswordValidationError("汉".repeat(24))).toBeNull();
    expect(getPasswordValidationError("汉".repeat(25))).toBeTruthy();
    expect(getPasswordValidationError("1234567")).toContain("至少 8");
  });
});

describe("上传前与表单提交前校验", () => {
  it("浏览器提前拦截超大或不允许的文件类型", () => {
    expect(validateUploadFileMeta({ type: "application/pdf", size: 1024 })).toBeNull();
    expect(validateUploadFileMeta({ type: "application/octet-stream", size: 100 })).toContain("不支持的文件类型");
    expect(validateUploadFileMeta({ type: "application/pdf", size: 21 * 1024 * 1024 })).toContain("20MB");
    expect(validateUploadFileMeta({ type: "application/pdf", size: 0 })).toContain("大小");
  });

  it("UploadFile 列表有 uploading 或 error 项时拒绝提交", async () => {
    expect(getUploadListValidationError([])).toBeNull();
    expect(getUploadListValidationError([{ status: "done", response: { id: "a" } }])).toBeNull();
    expect(getUploadListValidationError([{ status: "uploading" }])).toContain("上传中");
    expect(getUploadListValidationError([{ status: "error" }])).toContain("失败");
    await expect(uploadListReadyRule().validator(null, [{ status: "uploading" }])).rejects.toThrow("上传中");
    await expect(uploadListReadyRule().validator(null, [{ status: "done" }])).resolves.toBeUndefined();
  });
});
