import { describe, expect, it } from "vitest";
import {
  REMINDER_COOLDOWN_MS,
  buildCooldownEntityKey,
  buildLastSentMap,
  linkContractId,
  shouldSendWithCooldown
} from "@/server/jobs/notification-cooldown";
import { gapRatioFingerprint } from "@/server/jobs/daily-linkage-check";

const now = new Date("2026-12-28T04:00:00.000Z");

describe("提醒冷却与指纹纯函数", () => {
  it("从未发送/满 14 天可发, 冷却期内同指纹不重发, 指纹变化提前发", () => {
    expect(shouldSendWithCooldown(undefined, "BASE", now)).toBe(true);
    expect(shouldSendWithCooldown({ sentAt: new Date(now.getTime() - REMINDER_COOLDOWN_MS), fingerprint: "BASE" }, "BASE", now)).toBe(true);
    expect(shouldSendWithCooldown({ sentAt: new Date(now.getTime() - 1000), fingerprint: "BASE" }, "BASE", now)).toBe(false);
    expect(shouldSendWithCooldown({ sentAt: new Date(now.getTime() - 1000), fingerprint: "P20_40" }, "P40_60", now)).toBe(true);
  });

  it("lastSentMap 从 link.id 聚合每个接收人最近一条记录 (含软删记录输入, 不因用户删除消息而立刻重发)", () => {
    const rows = [
      { receiverUserId: "u1", link: { kind: "contract", id: "c1" }, entityKey: "T:c1:old", createdAt: new Date("2026-12-20T00:00:00Z") },
      { receiverUserId: "u1", link: { kind: "contract", id: "c1" }, entityKey: "T:c1:new", createdAt: new Date("2026-12-27T00:00:00Z") },
      { receiverUserId: "u2", link: { kind: "contract", id: "c1" }, entityKey: "T:c1:u2", createdAt: new Date("2026-12-26T00:00:00Z") },
      { receiverUserId: "u3", link: null, entityKey: "bad", createdAt: new Date("2026-12-28T00:00:00Z") }
    ];
    const map = buildLastSentMap(rows);
    expect(map.get("c1|u1")).toMatchObject({ fingerprint: "new" });
    expect(map.get("c1|u2")).toMatchObject({ fingerprint: "u2" });
    expect(map.size).toBe(2);
    expect(linkContractId(null)).toBeNull();
  });

  it("entityKey 按东八区日期且携带指纹", () => {
    expect(buildCooldownEntityKey("LINKAGE_NO_INVOICE", "c1", new Date("2026-12-28T16:30:00.000Z"), "BASE")).toBe("LINKAGE_NO_INVOICE:c1:20261229:BASE");
  });

  it("缺口比例粗档位只在跨档时视为变化", () => {
    expect(gapRatioFingerprint("100000", "79000")).toBe("P20_40");
    expect(gapRatioFingerprint("100000", "50000")).toBe("P40_60");
    expect(gapRatioFingerprint("100000", "20000")).toBe("P60_PLUS");
  });
});
