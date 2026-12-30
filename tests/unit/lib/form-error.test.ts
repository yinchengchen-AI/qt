import { describe, it, expect, vi } from "vitest";
import { applyApiFormError, extractApiFieldErrors, formatApiErrorMessage } from "@/lib/client/form-error";

describe("form-error 字段级 API 错误映射", () => {
  it("Zod issues details 转成 antd name path，并按中文标签汇总", () => {
    const err = {
      message: "contractNo: 合同编号不超过 50 字 (还有 1 个错误)",
      details: [
        { path: ["contractNo"], message: "合同编号不超过 50 字" },
        { path: ["educations", 0, "startDate"], message: "开始日期无效" },
        { path: ["totalAmount"], message: "金额必须大于 0" },
        { path: ["taxRate"], message: "税率无效" }
      ]
    };
    const entries = extractApiFieldErrors(err);
    expect(entries[1]!.name).toEqual(["educations", 0, "startDate"]);
    const msg = formatApiErrorMessage(err);
    expect(msg).toContain("合同编号：合同编号不超过 50 字");
    expect(msg).toContain("开始日期：开始日期无效");
    expect(msg).toContain("另有 1 项需检查");
    expect(msg).not.toContain("contractNo:");
  });

  it("errorCode 与常见业务 message 推断到对应字段；整句推断不重复加标签", () => {
    expect(extractApiFieldErrors({ errorCode: "PAYMENT_DUPLICATE_REF", message: "重复" })[0]!.name).toEqual(["bankRefNo"]);
    const dup = { message: "工号或邮箱已被使用" };
    expect(formatApiErrorMessage(dup)).toBe("工号或邮箱已被使用");
    expect(extractApiFieldErrors({ message: "合同编号 QT-1 已被使用" })[0]!.name).toEqual(["contractNo"]);
  });

  it("applyApiFormError 同时调用 setFields、scrollToField 和 notify，并在异常时保底提示", () => {
    const setFields = vi.fn();
    const scrollToField = vi.fn();
    const notify = vi.fn();
    applyApiFormError({ setFields, scrollToField }, { details: [{ path: ["bankRefNo"], message: "流水号重复" }] }, notify);
    expect(setFields).toHaveBeenCalledTimes(1);
    expect(scrollToField).toHaveBeenCalledWith(["bankRefNo"], expect.any(Object));
    expect(notify).toHaveBeenCalledWith("银行流水号：流水号重复");

    const notifyFallback = vi.fn();
    applyApiFormError({ setFields }, { message: "服务器繁忙" }, notifyFallback);
    expect(notifyFallback).toHaveBeenCalledWith("服务器繁忙");
  });
});
