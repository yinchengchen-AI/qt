export const CUSTOMER_INVOICE_PROFILE_KEYS = [
  "invoiceTitle",
  "invoiceTaxNo",
  "invoiceBankName",
  "invoiceBankAccount",
  "invoiceAddress",
  "invoicePhone"
] as const;

/**
 * 构造客户新建/编辑提交载荷。
 * ProForm onFinish 的 values 会过滤空值字段（被清空的输入变成 undefined/缺键），
 * 因此 6 个可清空开票字段必须从 getFieldsValue(true) 的原始值读取：
 * 空串/纯空白转显式 null 交给后端清空；字段从未注册（undefined）时不强行塞键。
 */
export function buildCustomerFormPayload(
  values: Record<string, unknown> & { region?: string[] },
  rawFormValues: Record<string, unknown>,
  opts: { isAdmin: boolean; province: string; city: string; district?: string; town?: string }
): Record<string, unknown> {
  const { region: _region, ...rest } = values;
  const payload: Record<string, unknown> = {
    ...rest,
    province: opts.province,
    city: opts.city,
    district: opts.district,
    town: opts.town
  };

  for (const key of CUSTOMER_INVOICE_PROFILE_KEYS) {
    const raw = key in rawFormValues ? rawFormValues[key] : values[key];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      payload[key] = trimmed === "" ? null : trimmed;
    } else if (raw === null) {
      payload[key] = null;
    }
  }

  // 非 ADMIN 不显示负责人控件, 提交也必须剥离 ownerUserId (避免触发服务端 403)
  if (!opts.isAdmin) delete payload.ownerUserId;
  return payload;
}
