import { describe, expect, it } from "vitest";
import { departmentListQuerySchema } from "@/lib/validators/department";

describe("departmentListQuerySchema", () => {
  it("按字符串字面值解析布尔查询参数", () => {
    expect(departmentListQuerySchema.parse({ tree: "false", includeInactive: "false" })).toMatchObject({
      tree: false,
      includeInactive: false
    });
    expect(departmentListQuerySchema.parse({ tree: "true", includeInactive: "true" })).toMatchObject({
      tree: true,
      includeInactive: true
    });
    expect(departmentListQuerySchema.parse({})).toMatchObject({
      tree: false,
      includeInactive: false
    });
  });
});
