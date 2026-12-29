import { describe, expect, it } from "vitest";
import { resolveAdminLanding } from "@/lib/shared/admin-nav";
import { ACTION, RESOURCE } from "@/lib/shared/permissions";

describe("resolveAdminLanding", () => {
  it("拥有 SYSTEM_OPS.READ 时优先落到 /admin/system", () => {
    expect(resolveAdminLanding([{ resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }])).toBe("/admin/system");
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }
      ])
    ).toBe("/admin/system");
  });

  it("无 SYSTEM_OPS.READ 但有 SYSTEM_CONFIG.READ 时落到 /admin/dictionaries", () => {
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] }
      ])
    ).toBe("/admin/dictionaries");
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] },
        { resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }
      ])
    ).toBe("/admin/dictionaries");
  });

  it("拥有全部系统子项权限但乱序输入时仍按优先级落到 /admin/system", () => {
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] },
        { resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.READ] }
      ])
    ).toBe("/admin/system");
  });

  it("仅有 OPERATION_LOG.READ 时落到 /admin/operation-logs 且优先于回收站与 AI 用量", () => {
    expect(resolveAdminLanding([{ resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] }])).toBe(
      "/admin/operation-logs"
    );
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] },
        { resource: RESOURCE.OPERATION_LOG, actions: [ACTION.READ] },
        { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }
      ])
    ).toBe("/admin/operation-logs");
  });

  it("SYSTEM_DATA.READ 与 AI_USAGE.READ 兜底顺序为回收站优先于 AI 用量", () => {
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] },
        { resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] }
      ])
    ).toBe("/admin/trash");
    expect(resolveAdminLanding([{ resource: RESOURCE.SYSTEM_DATA, actions: [ACTION.READ] }])).toBe("/admin/trash");
    expect(resolveAdminLanding([{ resource: RESOURCE.AI_USAGE, actions: [ACTION.READ] }])).toBe("/admin/ai-usage");
  });

  it("无任何匹配 READ 权限时回退到 /dashboard", () => {
    expect(resolveAdminLanding([])).toBe("/dashboard");
    expect(resolveAdminLanding([{ resource: RESOURCE.CUSTOMER, actions: [ACTION.READ] }])).toBe("/dashboard");
    expect(
      resolveAdminLanding([
        { resource: RESOURCE.SYSTEM_OPS, actions: [ACTION.CREATE, ACTION.UPDATE] },
        { resource: RESOURCE.SYSTEM_CONFIG, actions: [ACTION.EXPORT] }
      ])
    ).toBe("/dashboard");
  });
});
