import { toIsoDateTime } from "@/lib/shared/format";

export const PROFILE_DATE_FIELDS = new Set([
  "birthday",
  "entryDate",
  "probationEndDate",
  "formalDate",
  "resignationDate",
  "contractStartDate",
  "contractEndDate"
]);

export const ALL_PROFILE_SUBMIT_KEYS = [
  "gender", "birthday", "idCard", "education", "entryDate",
  "province", "city", "district", "addressDetail", "avatarAttachmentId",
  "position", "jobLevel", "employmentType", "probationEndDate", "formalDate", "resignationDate",
  "contractType", "contractStartDate", "contractEndDate",
  "salary", "bankAccount", "bankName", "socialSecurityAccount", "providentFundAccount",
  "remark"
] as const;

/** 兼容后端当前 `ok({ data })` 双层 data 包装（以及直接 ok(data) 的 mock）。 */
export function extractProfileDtoFromResponse(body: unknown): Record<string, unknown> | null {
  const asObj = (v: unknown): Record<string, unknown> | null =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const data = asObj(asObj(body)?.data);
  if (!data) return null;
  const nested = asObj(data.data);
  if (nested && "profile" in nested) return nested;
  return "profile" in data ? data : null;
}

/**
 * 本步 profile 切片规范化：
 * - undefined / 未触碰的 null 初值 → 不发送（不动）；
 * - 原本有值、当前被清空（null / undefined / ""）→ 显式发送 null（清空）；
 * - 日期转 ISO 字符串，身份证去空格转大写，银行卡去空格。
 */
export function normalizeProfileSliceForSubmit(
  rawProfileInput: Record<string, unknown>,
  baselineProfile: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const prepared: Record<string, unknown> = { ...rawProfileInput };

  if ("avatarUpload" in prepared || keys.includes("avatarAttachmentId")) {
    const avatarList = prepared.avatarUpload as Array<{ id?: string; response?: { id?: string } }> | undefined;
    const avatarId = avatarList?.[0]?.response?.id ?? avatarList?.[0]?.id;
    if (avatarId) {
      prepared.avatarAttachmentId = avatarId;
    } else if (Array.isArray(avatarList) && avatarList.length === 0 && baselineProfile.avatarAttachmentId) {
      prepared.avatarAttachmentId = null;
    } else if (prepared.avatarAttachmentId === undefined) {
      delete prepared.avatarAttachmentId;
    }
  }
  delete prepared.avatarUpload;

  for (const key of PROFILE_DATE_FIELDS) {
    if (!(key in prepared)) continue;
    const iso = toIsoDateTime(prepared[key]);
    if (iso !== undefined) prepared[key] = iso;
  }

  const out: Record<string, unknown> = {};
  for (const key of keys) {
    // 跨步合并值里未出现的 key 表示该步未参与本次输入，绝不当成"清空"处理。
    if (!(key in prepared)) continue;
    const value = prepared[key];
    const base = baselineProfile[key];
    const isEmpty = value === undefined || value === null || value === "";
    const hasBase = base !== undefined && base !== null && base !== "";
    if (isEmpty) {
      if (hasBase) out[key] = null;
      continue;
    }
    if (key === "idCard" && typeof value === "string") out[key] = value.trim().toUpperCase();
    else if (key === "bankAccount" && typeof value === "string") out[key] = value.replace(/\s+/g, "");
    else out[key] = value;
  }
  return out;
}

/** 证书附件列表转换：移除已有文件时 attachmentId 显式置 null，不再保留旧值。 */
export function normalizeCertificatesForSubmit(items: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const c = { ...((item as Record<string, unknown>) ?? {}) };
    const uploadList = c.attachmentUpload as Array<{ id?: string; response?: { id?: string } }> | undefined;
    if (Array.isArray(uploadList)) {
      if (uploadList.length > 0) {
        const id = uploadList[0]?.response?.id ?? uploadList[0]?.id;
        if (id) c.attachmentId = id;
      } else {
        c.attachmentId = null;
      }
    }
    delete c.attachmentUpload;
    return c;
  });
}

export function normalizeSkillsForSubmit(items: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const s = { ...((item as Record<string, unknown>) ?? {}) };
    if (!s.level) s.level = "INTERMEDIATE";
    return s;
  });
}
