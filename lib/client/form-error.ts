export type FieldErrorEntry = { name: Array<string | number>; errors: string[] };

type ApiErrorShape = {
  errorCode?: unknown;
  message?: unknown;
  details?: unknown;
};

const FIELD_LABELS: Record<string, string> = {
  name: "客户全称",
  customerType: "客户类型",
  unifiedSocialCreditCode: "统一社会信用代码",
  contactPhone: "联系电话",
  province: "省份",
  city: "城市",
  region: "所在地",
  customerId: "客户",
  contractId: "合同",
  invoiceId: "发票",
  contractNo: "合同编号",
  invoiceNo: "发票号",
  title: "标题",
  serviceType: "服务类型",
  paymentMethod: "付款方式",
  signerId: "签订人",
  ownerUserId: "负责人",
  signDate: "签订日期",
  startDate: "开始日期",
  endDate: "结束日期",
  amount: "金额",
  totalAmount: "合同总额",
  taxRate: "税率",
  receivedAt: "到账日期",
  bankRefNo: "银行流水号",
  bankAccount: "银行卡号",
  bankName: "开户行",
  reason: "原因",
  forceReason: "补录原因",
  applyDate: "申请日期",
  expectedIssueDate: "预计开票日",
  dueDate: "到期日",
  titleName: "抬头名称",
  taxNo: "税号",
  email: "邮箱",
  employeeNo: "工号",
  phone: "手机号",
  password: "密码",
  currentPassword: "当前密码",
  newPassword: "新密码",
  roleId: "角色",
  departmentId: "部门",
  attachments: "附件",
  profile: "档案",
  code: "代码",
  label: "标签",
  sort: "排序",
  content: "正文",
  targetRoles: "接收角色",
  effectiveRange: "生效期"
};

function normalizeNamePath(path: unknown): Array<string | number> | null {
  if (!Array.isArray(path) || path.length === 0) return null;
  const out: Array<string | number> = [];
  for (const seg of path) {
    if (typeof seg === "number" && Number.isInteger(seg)) out.push(seg);
    else if (typeof seg === "string" && seg.length > 0) out.push(seg);
    else return null;
  }
  return out;
}

function fieldLabel(name: Array<string | number>): string {
  for (let i = name.length - 1; i >= 0; i--) {
    const seg = String(name[i]);
    if (FIELD_LABELS[seg]) return FIELD_LABELS[seg];
  }
  const last = String(name[name.length - 1] ?? "");
  return /[\u4e00-\u9fa5]/.test(last) ? last : "表单内容";
}

function inferFieldFromMessage(message: string, errorCode: unknown): string[] | null {
  if (typeof errorCode === "string") {
    if (errorCode === "PAYMENT_DUPLICATE_REF") return ["bankRefNo"];
    if (errorCode === "INVOICE_INFO_INVALID") return ["invoiceNo"];
    if (errorCode === "INVOICE_OVER_LIMIT") return ["amount"];
    if (errorCode === "PAYMENT_OVER_INVOICE" || errorCode === "PAYMENT_OVER_CONTRACT") return ["amount"];
  }
  if (/合同编号.*已被使用|合同编号.*已存在/.test(message)) return ["contractNo"];
  if (/发票号.*已被使用|发票号.*已存在/.test(message)) return ["invoiceNo"];
  if (/统一社会信用代码已被/.test(message)) return ["unifiedSocialCreditCode"];
  if (/流水号.*已存在/.test(message)) return ["bankRefNo"];
  if (/工号或邮箱已被使用/.test(message)) return ["employeeNo", "email"];
  return null;
}

export function extractApiFieldErrors(error: ApiErrorShape): FieldErrorEntry[] {
  const details = error.details;
  const out: FieldErrorEntry[] = [];
  const push = (name: Array<string | number> | null, msg: unknown) => {
    if (!name || typeof msg !== "string" || !msg.trim()) return;
    const text = msg.trim();
    const existing = out.find((e) => e.name.join(".") === name.join("."));
    if (existing) {
      if (!existing.errors.includes(text)) existing.errors.push(text);
    } else {
      out.push({ name, errors: [text] });
    }
  };

  if (Array.isArray(details)) {
    for (const item of details) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { path?: unknown; message?: unknown };
      push(normalizeNamePath(rec.path), rec.message);
    }
  } else if (details && typeof details === "object") {
    const fe = (details as { fieldErrors?: unknown }).fieldErrors;
    if (fe && typeof fe === "object") {
      for (const [key, val] of Object.entries(fe as Record<string, unknown>)) {
        if (Array.isArray(val)) val.forEach((v) => push([key], v));
        else push([key], val);
      }
    }
  }
  if (out.length > 0) return out;

  const msg = typeof error.message === "string" ? error.message : "";
  const inferred = inferFieldFromMessage(msg, error.errorCode);
  return inferred ? inferred.map((key) => ({ name: [key], errors: [msg] })) : [];
}

export function formatApiErrorMessage(error: ApiErrorShape, fallback = "操作失败，请稍后重试"): string {
  const raw = typeof error.message === "string" ? error.message.trim() : "";
  const list = extractApiFieldErrors(error);
  if (list.length > 0) {
    // 推断出的字段错误与整条 message 相同（如“工号或邮箱已被使用”），直接保留原句不重复拼接。
    if (raw && list.every((entry) => entry.errors.length === 1 && entry.errors[0] === raw)) return raw;
    const shown = list.slice(0, 3).map((entry) => {
      const label = fieldLabel(entry.name);
      const first = entry.errors[0]!;
      return first.startsWith(`${label}：`) || first.startsWith(`${label}:`) ? first : `${label}：${first}`;
    });
    return shown.join("；") + (list.length > shown.length ? `（另有 ${list.length - shown.length} 项需检查）` : "");
  }
  if (!raw) return fallback;
  // Zod 兜底摘要中的英文 path 前缀尽量换成中文标签（形如 "contractNo: xxx (还有 2 个错误)"）。
  const m = raw.match(/^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/);
  if (m && FIELD_LABELS[m[1]!]) return `${FIELD_LABELS[m[1]!]}：${m[2]}`;
  return raw;
}

type LooseFormMethod = { bivarianceHack(...args: unknown[]): void }["bivarianceHack"];

export type FormErrorTarget = {
  setFields?: LooseFormMethod;
  scrollToField?: LooseFormMethod;
};

export function applyApiFormError(
  form: FormErrorTarget | null | undefined,
  error: ApiErrorShape,
  notify: (text: string) => void,
  fallback = "操作失败，请稍后重试"
): void {
  const entries = extractApiFieldErrors(error);
  if (form && entries.length > 0) {
    try {
      form.setFields?.(entries);
      form.scrollToField?.(entries[0]!.name, { behavior: "smooth", block: "center" });
    } catch {
      // 某些 ProForm 包装实例不支持部分方法时仍保留顶部/消息提示。
    }
  }
  notify(formatApiErrorMessage(error, fallback));
}
