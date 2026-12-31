import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import dayjs from "dayjs";
import { Button, Modal } from "antd";
import { ProForm } from "@ant-design/pro-components";
import { AnnouncementTab } from "@/app/(app)/messages/_components/announcement-tab";
import { HookHarness, findByType } from "@/tests/helpers/hook-harness";
import type { AnnouncementItem } from "@/lib/types/announcement";
import { ACTION, RESOURCE, type Permission } from "@/lib/shared/permissions";

const apiMocks = vi.hoisted(() => ({
  fetchAnnouncementsPage: vi.fn(),
  fetchAnnouncementReads: vi.fn(),
  saveAnnouncementApi: vi.fn(),
  deleteAnnouncementApi: vi.fn()
}));
const formMock = vi.hoisted(() => ({
  resetFields: vi.fn(),
  submit: vi.fn(),
  setFields: vi.fn(),
  scrollToField: vi.fn()
}));
const msgMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const modalMock = vi.hoisted(() => ({ confirm: vi.fn() }));
const sessionHolder = vi.hoisted(() => ({
  user: {
    id: "ops-self",
    roleCode: "OPS",
    permissions: [
      { resource: "ANNOUNCEMENT", actions: ["READ", "CREATE", "UPDATE", "DELETE"] }
    ] as Permission[]
  }
}));
const swrMock = vi.hoisted(() => vi.fn());

vi.mock("swr", () => ({ default: (key: unknown) => swrMock(key) }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: sessionHolder.user }, status: "authenticated" })
}));
vi.mock("@/lib/client/use-breakpoint", () => ({
  useResponsive: () => ({ isMobile: false, isPhone: false })
}));
vi.mock("@/lib/client/message-api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/client/message-api")>();
  return { ...mod, ...apiMocks };
});
vi.mock("@ant-design/pro-components", () => {
  const FormStub = Object.assign(() => null, {
    useForm: () => [formMock]
  });
  const FieldStub = () => null;
  return {
    ProForm: FormStub,
    ProFormText: FieldStub,
    ProFormTextArea: FieldStub,
    ProFormSelect: FieldStub,
    ProFormDateRangePicker: FieldStub,
    ProFormSwitch: FieldStub
  };
});

const items: AnnouncementItem[] = [
  {
    id: "a-own",
    title: "本人公告",
    content: "内容",
    pinned: true,
    effectiveFrom: "2027-01-01T16:00:00.000Z",
    effectiveTo: null,
    targetRoles: [],
    publishUserId: "ops-self",
    publishAt: "2026-12-30T02:00:00Z",
    readAt: null,
    readCount: 2,
    readTotal: 10
  },
  {
    id: "a-other",
    title: "他人公告",
    content: "他人正文",
    pinned: false,
    effectiveFrom: null,
    effectiveTo: null,
    targetRoles: ["OPS"],
    publishUserId: "ops-other",
    publishAt: "2026-12-29T02:00:00Z",
    readAt: "2026-12-29T03:00:00Z",
    readCount: 1,
    readTotal: 10
  }
];

const appContext = new Map<unknown, unknown>([
  ["app-context", { message: msgMock, modal: modalMock, notification: {} }]
]);

function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: unknown }>(node)) return textOf(node.props.children);
  return "";
}

function buttonTexts(tree: unknown): string[] {
  return findByType(tree, Button).map((b) => textOf(b.props.children));
}

function editButtons(tree: unknown) {
  return findByType(tree, Button).filter((b) => textOf(b.props.children) === "编辑公告");
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionHolder.user = {
    id: "ops-self",
    roleCode: "OPS",
    permissions: [{ resource: "ANNOUNCEMENT", actions: ["READ", "CREATE", "UPDATE", "DELETE"] }]
  };
  swrMock.mockImplementation((key: unknown) => {
    if (Array.isArray(key)) {
      return {
        data: { list: items, total: 12, page: 1, pageSize: 10 },
        error: undefined,
        isLoading: false,
        isValidating: false,
        mutate: vi.fn(async () => undefined)
      };
    }
    return {
      data: undefined,
      error: undefined,
      isLoading: false,
      isValidating: false,
      mutate: vi.fn()
    };
  });
});

describe("AnnouncementTab", () => {
  it("OPS 仅可编辑/删除本人公告,可查看已读名单与发布公告", async () => {
    const h = new HookHarness(AnnouncementTab, {}, { contexts: appContext });
    await h.flush();
    const texts = buttonTexts(h.tree);
    expect(texts).toContain("发布公告");
    expect(texts.filter((x) => x.includes("编辑公告"))).toHaveLength(1);
    expect(texts.filter((x) => x.includes("已读"))).toHaveLength(2);
    expect(editButtons(h.tree)).toHaveLength(1);
    h.unmount();
  });

  it("编辑只有起期的公告时回填 [start, null],提交单边生效期正确转 ISO", async () => {
    apiMocks.saveAnnouncementApi.mockResolvedValueOnce(items[0]);
    const h = new HookHarness(AnnouncementTab, {}, { contexts: appContext });
    await h.flush();
    (editButtons(h.tree)[0]!.props.onClick as () => void)();
    await h.flush();

    const editModal = findByType(h.tree, Modal).find((m) => m.props.title === "编辑公告")!;
    expect(editModal.props.open).toBe(true);
    const proForm = findByType(h.tree, ProForm)[0]!;
    const initial = proForm.props.initialValues as {
      effectiveRange: [dayjs.Dayjs | null, dayjs.Dayjs | null];
    };
    expect(initial.effectiveRange[0]?.format("YYYY-MM-DD")).toBe(
      dayjs("2027-01-01T16:00:00.000Z").format("YYYY-MM-DD")
    );
    expect(initial.effectiveRange[1]).toBeNull();

    const onFinish = proForm.props.onFinish as (values: Record<string, unknown>) => Promise<boolean>;
    await expect(
      onFinish({ ...initial, effectiveRange: [dayjs("2027-01-01"), null] })
    ).resolves.toBe(true);
    expect(apiMocks.saveAnnouncementApi).toHaveBeenCalledWith(
      expect.objectContaining({
        effectiveFrom: dayjs("2027-01-01").startOf("day").toISOString(),
        effectiveTo: null
      }),
      "a-own"
    );
    h.unmount();
  });

  it("后端字段错误映射到 effectiveRange 且保留已打开弹窗,本地起止倒置不发请求", async () => {
    const { ApiRequestError } = await import("@/lib/client/message-api");
    apiMocks.saveAnnouncementApi.mockRejectedValueOnce(
      new ApiRequestError("生效期止期必须晚于或等于起期", 400, "VALIDATION_FAILED", [
        { path: ["effectiveTo"], message: "生效期止期必须晚于或等于起期" }
      ])
    );
    const h = new HookHarness(AnnouncementTab, {}, { contexts: appContext });
    await h.flush();
    const createBtn = findByType(h.tree, Button).find(
      (b) => textOf(b.props.children) === "发布公告"
    )!;
    (createBtn.props.onClick as () => void)();
    await h.flush();
    expect(findByType(h.tree, Modal).find((m) => m.props.title === "发布公告")!.props.open).toBe(true);

    const proForm = findByType(h.tree, ProForm)[0]!;
    const onFinish = proForm.props.onFinish as (values: Record<string, unknown>) => Promise<boolean>;

    await expect(
      onFinish({
        title: "标题",
        content: "正文",
        effectiveRange: [dayjs("2027-03-02"), dayjs("2027-03-01")]
      })
    ).resolves.toBe(false);
    expect(apiMocks.saveAnnouncementApi).not.toHaveBeenCalled();
    expect(msgMock.error).toHaveBeenCalledWith("生效期止期必须晚于或等于起期");

    await expect(
      onFinish({
        title: "标题",
        content: "正文",
        effectiveRange: [dayjs("2027-03-01"), dayjs("2027-03-01")]
      })
    ).resolves.toBe(false);
    expect(formMock.setFields).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ name: ["effectiveRange"], errors: ["生效期止期必须晚于或等于起期"] })
      ])
    );
    expect(findByType(h.tree, Modal).find((m) => m.props.title === "发布公告")!.props.open).toBe(true);
    h.unmount();
  });

  it("公告权限矩阵缺 CREATE 时不露出发布按钮", async () => {
    sessionHolder.user.permissions = [{ resource: RESOURCE.ANNOUNCEMENT, actions: [ACTION.READ] }];
    sessionHolder.user.roleCode = "SALES";
    const h = new HookHarness(AnnouncementTab, {}, { contexts: appContext });
    await h.flush();
    expect(buttonTexts(h.tree)).not.toContain("发布公告");
    h.unmount();
  });
});
