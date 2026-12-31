import { describe, expect, it } from "vitest";
import dayjs from "dayjs";
import {
  announcementFormValues,
  buildAnnouncementPayload,
  getAnnouncementCapabilities,
  normalizeAnnouncementApiError
} from "@/app/(app)/messages/_components/announcement-model";
import type { AnnouncementItem } from "@/lib/types/announcement";
import { RESOURCE, ACTION, type Permission } from "@/lib/shared/permissions";

const baseItem: AnnouncementItem = {
  id: "a-1",
  title: "通知标题",
  content: "正文内容",
  pinned: true,
  effectiveFrom: "2026-12-01T16:00:00.000Z",
  effectiveTo: null,
  targetRoles: ["SALES"],
  publishUserId: "ops-owner",
  publishAt: "2026-12-01T02:00:00.000Z",
  readAt: null,
  readCount: 1,
  readTotal: 10
};

describe("公告能力判断", () => {
  const crudPerms: Permission[] = [
    { resource: RESOURCE.ANNOUNCEMENT, actions: [ACTION.READ, ACTION.CREATE, ACTION.UPDATE, ACTION.DELETE] }
  ];

  it("发布看 CREATE 权限;改删同时要求权限点与发布人本人/ADMIN", () => {
    expect(
      getAnnouncementCapabilities({ userId: "ops-owner", roleCode: "OPS", permissions: [...crudPerms] }, baseItem)
    ).toEqual({ canCreate: true, canViewReads: true, canEdit: true, canDelete: true });

    expect(
      getAnnouncementCapabilities({ userId: "ops-other", roleCode: "OPS", permissions: [...crudPerms] }, baseItem)
    ).toEqual({ canCreate: true, canViewReads: true, canEdit: false, canDelete: false });

    expect(
      getAnnouncementCapabilities({ userId: "admin-1", roleCode: "ADMIN", permissions: [...crudPerms] }, baseItem)
    ).toMatchObject({ canEdit: true, canDelete: true });

    expect(
      getAnnouncementCapabilities({ userId: "sales-1", roleCode: "SALES", permissions: [] }, baseItem)
    ).toEqual({ canCreate: false, canViewReads: false, canEdit: false, canDelete: false });
  });
});

describe("公告表单转换与错误映射", () => {
  it("只有起期或只有止期时均可正确回填,清空后提交 null", () => {
    const values = announcementFormValues(baseItem);
    expect(values.effectiveRange?.[0]?.isSame(dayjs(baseItem.effectiveFrom))).toBe(true);
    expect(values.effectiveRange?.[1]).toBeNull();

    const payload = buildAnnouncementPayload(values);
    expect(payload.effectiveFrom).toBe(dayjs(baseItem.effectiveFrom).startOf("day").toISOString());
    expect(payload.effectiveTo).toBeNull();

    const onlyTo = buildAnnouncementPayload(
      announcementFormValues({ ...baseItem, effectiveFrom: null, effectiveTo: "2027-01-10T16:00:00.000Z" })
    );
    expect(onlyTo.effectiveFrom).toBeNull();
    expect(onlyTo.effectiveTo).toBe(dayjs("2027-01-10T16:00:00.000Z").endOf("day").toISOString());
  });

  it("默认表单给 pinned=false/targetRoles=[] 并去除首尾空白", () => {
    const values = announcementFormValues(null);
    expect(values.pinned).toBe(false);
    expect(values.targetRoles).toEqual([]);
    const payload = buildAnnouncementPayload({ ...values, title: "  新标题  ", content: "  正文  " });
    expect(payload.title).toBe("新标题");
    expect(payload.content).toBe("正文");
    expect(payload.effectiveFrom).toBeNull();
    expect(payload.effectiveTo).toBeNull();
  });

  it("起期晚于止期时拒绝生成 payload", () => {
    expect(() =>
      buildAnnouncementPayload({
        ...announcementFormValues(null),
        title: "标题",
        content: "正文",
        effectiveRange: [dayjs("2027-02-02"), dayjs("2027-02-01")]
      })
    ).toThrow("生效期止期必须晚于或等于起期");
  });

  it("后端 effectiveFrom/effectiveTo 字段错误映射到 effectiveRange 控件", () => {
    const err = normalizeAnnouncementApiError({
      code: 400,
      errorCode: "VALIDATION_FAILED",
      message: "effectiveTo: 生效期止期必须晚于或等于起期",
      details: [{ path: ["effectiveTo"], message: "生效期止期必须晚于或等于起期" }]
    });
    expect(err.details).toEqual([
      { path: ["effectiveRange"], message: "生效期止期必须晚于或等于起期" }
    ]);

    const apiError = normalizeAnnouncementApiError({
      code: 400,
      errorCode: "VALIDATION_FAILED",
      message: "生效期止期必须晚于或等于起期"
    });
    expect(apiError.details).toEqual([
      { path: ["effectiveRange"], message: "生效期止期必须晚于或等于起期" }
    ]);
  });
});
