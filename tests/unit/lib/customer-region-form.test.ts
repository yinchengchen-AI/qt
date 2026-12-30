import { describe, it, expect } from "vitest";
import { ZHEJIANG_DIVISIONS } from "@/lib/shared/china-divisions";
import { codesForDivisionLabels, labelsForDivisionCodes, mergeRegionIntoAddress } from "@/lib/customer/region-form";
import { customerCreateSchema } from "@/lib/validators/customer";

describe("客户所在地与地址合并纯函数", () => {
  it("改选区域只替换开头旧区域前缀，门牌和房间号完整保留", () => {
    const next = mergeRegionIntoAddress("浙江省杭州市西湖区测试路1号 3幢502室", ["浙江省", "杭州市", "西湖区"], ["浙江省", "宁波市", "海曙区"]);
    expect(next).toBe("浙江省宁波市海曙区测试路1号 3幢502室");
  });

  it("之前只选了省市、后补选区时也能替换前缀；完全自定义地址不被强行覆盖", () => {
    expect(mergeRegionIntoAddress("浙江省杭州市文三路9号", ["浙江省", "杭州市"], ["浙江省", "杭州市", "西湖区"])).toBe("浙江省杭州市西湖区文三路9号");
    expect(mergeRegionIntoAddress("客户指定的完全自定义收件地址", ["浙江省", "杭州市"], ["浙江省", "宁波市"])).toBe("客户指定的完全自定义收件地址");
    expect(mergeRegionIntoAddress("", [], ["浙江省", "杭州市"])).toBe("浙江省杭州市");
  });

  it("历史 label 与 code 路径可往返转换", () => {
    const codes = codesForDivisionLabels(["浙江省", "杭州市", "西湖区"], ZHEJIANG_DIVISIONS);
    expect(codes.length).toBe(3);
    expect(labelsForDivisionCodes(ZHEJIANG_DIVISIONS, codes)).toEqual(["浙江省", "杭州市", "西湖区"]);
    expect(labelsForDivisionCodes(ZHEJIANG_DIVISIONS, ["not-exist"])).toBeNull();
  });
});

describe("统一社会信用代码归一化", () => {
  it("自动 trim + 大写后执行校验，首尾空格不再误伤", () => {
    const schema = customerCreateSchema;
    const body17 = "91330100MA27X8Y91";
    const weights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
    const alphabet = "0123456789ABCDEFGHJKLMNPQRTUWXY";
    const sum = [...body17].reduce((acc, ch, i) => acc + alphabet.indexOf(ch) * weights[i]!, 0);
    const valid = body17 + alphabet[(31 - (sum % 31)) % 31];
    const parsed = schema.safeParse({
      name: "测试客户",
      customerType: "ENTERPRISE",
      province: "浙江省",
      city: "杭州市",
      contactPhone: "13800000000",
      unifiedSocialCreditCode: `  ${valid.toLowerCase()}  `
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.unifiedSocialCreditCode).toBe(valid);
  });
});
