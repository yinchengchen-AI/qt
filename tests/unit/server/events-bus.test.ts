// 领域事件总线单元测试
//
// 覆盖:
//   - emit 一次性 createMany 写入消息
//   - buildMessage 各分支 title/content/link 正确
//   - link 额外字段（如 suggest）透传
//   - 未处理事件类型抛错
import { describe, it, expect, beforeEach, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  createManyCalls: [] as Array<{ data: Array<Record<string, unknown>>; skipDuplicates?: boolean }>
}));

vi.mock("@/server/db/prisma", () => ({
  prisma: {
    message: {
      createMany: vi.fn(async (args: { data: Array<Record<string, unknown>>; skipDuplicates?: boolean }) => {
        mockState.createManyCalls.push(args);
        return { count: args.data.length };
      }),
      findMany: vi.fn(async () => [])
    },
    messagePreference: {
      findMany: vi.fn(async () => [] as Array<{ userId: string; type: string }>)
    }
  }
}));

import { prisma } from "@/server/db/prisma";
import { emit, type DomainEvent } from "@/server/events/bus";

beforeEach(() => {
  mockState.createManyCalls = [];
});

const makeEvent = (type: DomainEvent["type"], payload: Record<string, unknown>, receivers: string[]): DomainEvent => ({
  type,
  payload,
  receivers
});

describe("emit", () => {
  it("空接收人直接返回 0", async () => {
    const r = await emit(prisma, makeEvent("PAYMENT_RECEIVED", { amount: 100 }, []));
    expect(r).toBe(0);
    expect(mockState.createManyCalls).toHaveLength(0);
  });

  it("createMany 批量写入 inbox 消息", async () => {
    const ev = makeEvent("PAYMENT_RECEIVED", { paymentId: "p-1", paymentNo: "PN-1", amount: 100, customerName: "客户 A" }, ["u-1", "u-2"]);
    const r = await emit(prisma, ev);
    expect(r).toBe(2);
    expect(mockState.createManyCalls).toHaveLength(1);
    expect(mockState.createManyCalls[0]!.data).toHaveLength(2);
    expect(mockState.createManyCalls[0]!.data[0]!).toMatchObject({
      receiverUserId: "u-1",
      type: "PAYMENT_RECEIVED"
    });
  });

  it("CONTRACT_EXPIRING 消息包含 daysLeft", async () => {
    const ev = makeEvent("CONTRACT_EXPIRING", {
      contractId: "c-1",
      contractNo: "CT-2026-001",
      endDate: "2026-12-31",
      daysLeft: 7
    }, ["u-1"]);
    await emit(prisma, ev);
    const data = mockState.createManyCalls[0]!.data;
    expect(data[0]!).toMatchObject({
      title: "合同 CT-2026-001 将于 7 天后到期",
      link: { kind: "contract", id: "c-1" }
    });
  });

  it("emit 显式 entityKey 会写入 data 且调用 skipDuplicates", async () => {
    const ev: DomainEvent = {
      ...makeEvent("PAYMENT_RECEIVED", { paymentId: "p-99", paymentNo: "PN-99", amount: 200, customerName: "客户 X" }, ["u-1", "u-2"]),
      entityKey: "PAYMENT_RECEIVED:p-99"
    };
    await emit(prisma, ev);
    expect(mockState.createManyCalls).toHaveLength(1);
    const args = mockState.createManyCalls[0]!;
    expect(args.skipDuplicates).toBe(true);
    expect(args.data.every((d) => d.entityKey === "PAYMENT_RECEIVED:p-99")).toBe(true);
  });

  it("emit 不传 entityKey 时 data.entityKey 为 null (走宽松去重)", async () => {
    await emit(prisma, makeEvent("CONTRACT_EXPIRING", {
      contractId: "c-no-key", contractNo: "X", endDate: "2026-12-31", daysLeft: 1
    }, ["u-1"]));
    expect(mockState.createManyCalls[0]!.data[0]!.entityKey).toBeNull();
    expect(mockState.createManyCalls[0]!.skipDuplicates).toBe(true);
  });
});

describe("buildMessage default case (历史消息 fallback)", () => {
  it("未处理事件类型不再抛错, 渲染为占位提示", async () => {
    // 历史上 assertNever 抛错, 但 v0.5.0 后 PG Message 表可能含历史未知 type 的 row,
    // 渲染时不能让一个陌生 type 把整页渲染崩掉; 改走 fallback
    const ev = { type: "UNKNOWN_EVENT", payload: {}, receivers: ["u-1"] } as unknown as DomainEvent;
    const r = await emit(prisma, ev);
    expect(r).toBe(1);
    const data = mockState.createManyCalls[0]!.data;
    expect(data[0]!).toMatchObject({
      title: "历史消息 (UNKNOWN_EVENT)",
      content: "该消息类型已下线, 详情请联系管理员"
    });
  });
});
