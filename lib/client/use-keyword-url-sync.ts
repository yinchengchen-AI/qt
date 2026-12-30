"use client";

import { useEffect, type RefObject } from "react";

export type KeywordFormLike = {
  getFieldValue?: (name: string) => unknown;
  setFieldsValue?: (values: Record<string, unknown>) => void;
  submit?: () => unknown;
};

/** 返回是否需要触发表单查询：仅在当前表单 keyword 与 URL 不一致时提交，避免首屏双请求。 */
export function syncKeywordFieldToUrl(keyword: string | undefined, form: KeywordFormLike | null | undefined): boolean {
  if (!form) return false;
  const expected = keyword ?? "";
  const current = form.getFieldValue?.("keyword");
  const currentStr = typeof current === "string" ? current : current == null ? "" : String(current);
  if (currentStr === expected) return false;
  form.setFieldsValue?.({ keyword: keyword ?? undefined });
  return true;
}

export function useKeywordUrlSync(
  initialKeyword: string | undefined,
  formRef: RefObject<KeywordFormLike | undefined>
): void {
  useEffect(() => {
    if (syncKeywordFieldToUrl(initialKeyword, formRef.current)) {
      void Promise.resolve(formRef.current?.submit?.()).catch(() => {});
    }
  }, [initialKeyword, formRef]);
}
