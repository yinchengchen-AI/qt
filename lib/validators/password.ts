import { z } from "zod";

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** bcrypt 只读取前 72 字节；统一同时约束最小字符数与最大 UTF-8 字节数。 */
export function getPasswordValidationError(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 8) return "密码至少 8 个字符";
  if (utf8ByteLength(value) > 72) {
    return "密码过长：编码后不能超过 72 字节（约 24 个汉字或 72 个英文字符）";
  }
  return null;
}

export const passwordSchema = z.string().superRefine((value, ctx) => {
  const message = getPasswordValidationError(value);
  if (message) ctx.addIssue({ code: "custom", message });
});

export function passwordFieldRule() {
  return {
    validator: async (_rule: unknown, value: unknown) => {
      const err = getPasswordValidationError(value);
      if (err) throw new Error(err);
    }
  };
}
