import { describe, it, expect } from "vitest";
import { isSameReleaseVersion } from "@/lib/shared/release-version";

describe("isSameReleaseVersion", () => {
  it("运行版本带 sha 构建后缀也能匹配 vX.Y.Z", () => {
    expect(isSameReleaseVersion("0.30.0+41c36db.1229", "v0.30.0")).toBe(true);
    expect(isSameReleaseVersion("v0.30.0", "0.30.0")).toBe(true);
    expect(isSameReleaseVersion("0.29.0+41c36db", "v0.30.0")).toBe(false);
  });

  it("忽略首尾空白与前导 v/V 大小写", () => {
    expect(isSameReleaseVersion("  v0.30.0  ", " 0.30.0 ")).toBe(true);
    expect(isSameReleaseVersion("V0.30.0+abc", "v0.30.0")).toBe(true);
  });

  it("不同主版本号返回 false", () => {
    expect(isSameReleaseVersion("0.29.0", "v0.30.0")).toBe(false);
    expect(isSameReleaseVersion("0.30.1+sha", "v0.30.0")).toBe(false);
  });

  it("空串或纯空白返回 false", () => {
    expect(isSameReleaseVersion("", "v0.30.0")).toBe(false);
    expect(isSameReleaseVersion("v0.30.0", "")).toBe(false);
    expect(isSameReleaseVersion("", "")).toBe(false);
    expect(isSameReleaseVersion("   ", "0.30.0")).toBe(false);
    expect(isSameReleaseVersion("v", "v")).toBe(false);
  });
});
