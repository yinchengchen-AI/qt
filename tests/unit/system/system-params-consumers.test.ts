import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";

type EmittedEvent = {
  type: string;
  payload: Record<string, unknown>;
  entityKey?: string;
  receivers: string[];
};

type MockContract = {
  id: string;
  contractNo: string;
  customerName: string;
  status: string;
  startDate: Date;
  endDate: Date;
  totalAmount: number;
  ownerUserId: string;
  deletedAt: Date | null;
  renewedFromId: string | null;
};

type MockInvoice = {
  id: string;
  contractId: string;
  invoiceNo: string;
  customerName: string;
  status: string;
  amount: number;
  applyDate: Date;
  actualIssueDate: Date | null;
  dueDate?: Date | null;
  deletedAt: Date | null;
};

type LoginUserRow = {
  id: string;
  employeeNo: string;
  failedLoginCount: number;
  lastFailedLoginAt: Date | null;
  lockedUntil: Date | null;
};

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const harness = vi.hoisted(() => {
  const defaults = (): Record<string, unknown> => ({
    "contract.expireRemindDays": [30, 7, 1],
    "invoice.overdueRemindDays": 30,
    "certificate.expireRemindDays": [30, 15, 7],
    "linkage.noInvoiceDays": 30,
    "linkage.invoicePaymentGapDays": 30,
    "reminder.cooldownDays": 14,
    "message.archiveAfterReadDays": 90,
    "message.purgeDeletedAfterDays": 30,
    "security.userLockMinutes": 15,
    "security.userMaxFails": 5
  });

  const state = {
    cfg: new Map<string, unknown>(Object.entries(defaults())),
    contracts: [] as Array<{
      id: string;
      contractNo: string;
      customerName: string;
      status: string;
      startDate: Date;
      endDate: Date;
      totalAmount: number;
      ownerUserId: string;
      deletedAt: Date | null;
      renewedFromId: string | null;
    }>,
    invoices: [] as Array<{
      id: string;
      contractId: string;
      invoiceNo: string;
      customerName: string;
      status: string;
      amount: number;
      applyDate: Date;
      actualIssueDate: Date | null;
      deletedAt: Date | null;
    }>,
    payments: [] as Array<{
      id: string;
      paymentNo: string;
      contractId: string;
      invoiceId: string | null;
      amount: number;
      status: string;
      receivedAt: Date;
      deletedAt: Date | null;
      allocations?: Array<{ invoiceId: string; amount: number }>;
    }>,
    messages: [] as Array<{
      type: string;
      receiverUserId: string;
      link: unknown;
      entityKey: string | null;
      createdAt: Date;
    }>,
    certs: [] as Array<{
      id: string;
      name: string;
      expiryDate: Date;
      deletedAt: Date | null;
      userId: string;
    }>,
    users: [{ id: "u-finance", role: { code: "FINANCE" } }] as Array<{ id: string; role: { code: string } }>,
    emitted: [] as Array<{
      type: string;
      payload: Record<string, unknown>;
      entityKey?: string;
      receivers: string[];
    }>,
    certificateNotices: [] as Array<{ certificateId: string; threshold: number }>,
    loginUser: null as {
      id: string;
      employeeNo: string;
      failedLoginCount: number;
      lastFailedLoginAt: Date | null;
      lockedUntil: Date | null;
    } | null
  };

  return { defaults, state };
});

vi.mock("@/server/services/system/config", () => ({
  getConfig: vi.fn((k: string) => harness.state.cfg.get(k)),
  ensureConfigFresh: vi.fn(async () => {})
}));

vi.mock("@/server/events/bus", () => ({
  emit: vi.fn(async (_p: unknown, ev: EmittedEvent) => {
    harness.state.emitted.push(ev);
    return ev.receivers.length;
  }),
  listAdminUserIds: vi.fn(async () => ["u-admin"])
}));

vi.mock("@/server/notifications/hub", () => ({
  flushPendingKicks: vi.fn()
}));

vi.mock("@/server/auth/permissions", () => ({
  requirePermission: vi.fn()
}));

vi.mock("@/server/db/prisma", () => {
  const s = harness.state;

  const contractFindMany = vi.fn(async (args: {
    where?: {
      status?: string;
      deletedAt?: null;
      endDate?: { gte?: Date; lt?: Date };
      renewedFromId?: string | { in: string[] };
    };
  }) => {
    const w = args.where ?? {};
    return s.contracts.filter((c) => {
      if (w.status !== undefined && c.status !== w.status) return false;
      if (w.deletedAt === null && c.deletedAt !== null) return false;
      if (w.endDate?.gte && c.endDate.getTime() < w.endDate.gte.getTime()) return false;
      if (w.endDate?.lt && c.endDate.getTime() >= w.endDate.lt.getTime()) return false;
      if (typeof w.renewedFromId === "string" && c.renewedFromId !== w.renewedFromId) return false;
      if (w.renewedFromId && typeof w.renewedFromId === "object" && !w.renewedFromId.in.includes(c.renewedFromId ?? "")) return false;
      return true;
    });
  });

  const invoiceFindMany = vi.fn(async (args: {
    where?: {
      contractId?: string;
      status?: string;
      deletedAt?: null;
      actualIssueDate?: { lte?: Date };
    };
  }) => {
    const w = args.where ?? {};
    return s.invoices
      .filter((i) => {
        if (w.contractId !== undefined && i.contractId !== w.contractId) return false;
        if (w.status !== undefined && i.status !== w.status) return false;
        if (w.deletedAt === null && i.deletedAt !== null) return false;
        if (w.actualIssueDate?.lte && (!i.actualIssueDate || i.actualIssueDate.getTime() > w.actualIssueDate.lte.getTime())) return false;
        return true;
      })
      .map((i) => ({
        ...i,
        contract: { ownerUserId: s.contracts.find((c) => c.id === i.contractId)?.ownerUserId ?? "u-owner" }
      }));
  });

  const messageFindMany = vi.fn(async (args: {
    where?: {
      type?: string | { in: string[] };
      receiverUserId?: { in: string[] };
      createdAt?: { gte?: Date };
    };
  }) => {
    const w = args.where ?? {};
    return s.messages.filter((m) => {
      if (typeof w.type === "string" && m.type !== w.type) return false;
      if (w.type && typeof w.type === "object" && !w.type.in.includes(m.type)) return false;
      if (w.receiverUserId && !w.receiverUserId.in.includes(m.receiverUserId)) return false;
      if (w.createdAt?.gte && m.createdAt.getTime() < w.createdAt.gte.getTime()) return false;
      return true;
    });
  });

  const txClient = {
    $queryRaw: vi.fn(async () => [{ locked: true }]),
    contract: {
      findMany: contractFindMany,
      findFirst: vi.fn(async (args: { where: { id: string; deletedAt?: null } }) =>
        s.contracts.find((c) => c.id === args.where.id && (args.where.deletedAt === null ? c.deletedAt === null : true)) ?? null
      )
    },
    invoice: {
      findMany: invoiceFindMany,
      groupBy: vi.fn(async (args: { where: { contractId: { in: string[] }; status: { in: string[] } } }) => {
        const result: Array<{ contractId: string; _sum: { amount: number }; _max: { actualIssueDate: Date | null } }> = [];
        for (const contractId of args.where.contractId.in) {
          const list = s.invoices.filter((i) =>
            i.contractId === contractId &&
            args.where.status.in.includes(i.status) &&
            i.deletedAt === null
          );
          if (list.length === 0) continue;
          const amount = list.reduce((sum, i) => sum + i.amount, 0);
          const dates = list.map((i) => i.actualIssueDate).filter((d): d is Date => d !== null);
          const latest = dates.length > 0 ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null;
          result.push({ contractId, _sum: { amount }, _max: { actualIssueDate: latest } });
        }
        return result;
      })
    },
    payment: {
      findMany: vi.fn(async (args: {
        where?: {
          contractId?: string;
          deletedAt?: null;
          status?: { in?: string[] };
          OR?: Array<{
            invoiceId?: { in?: string[] };
            allocations?: { some?: { invoiceId?: { in?: string[] } } };
          }>;
        };
      }) =>
        s.payments
          .filter((p) =>
            (args.where?.contractId === undefined || p.contractId === args.where.contractId) &&
            (args.where?.deletedAt === undefined || p.deletedAt === args.where.deletedAt) &&
            (!args.where?.status?.in || args.where.status.in.includes(p.status)) &&
            (!args.where?.OR?.length || args.where.OR.some((cond) => {
              const directIds = cond.invoiceId?.in;
              if (directIds && p.invoiceId && directIds.includes(p.invoiceId)) return true;
              const allocIds = cond.allocations?.some?.invoiceId?.in;
              return allocIds ? (p.allocations ?? []).some((a) => allocIds.includes(a.invoiceId)) : false;
            }))
          )
          .map((p) => ({ ...p, allocations: p.allocations ?? [] }))
      ),
      groupBy: vi.fn(async (args: {
        by: string[];
        where: { invoiceId?: { in: string[] }; contractId?: { in: string[] }; status: { in: string[] } };
      }) => {
        const key = args.by.includes("invoiceId") ? "invoiceId" : "contractId";
        const groups = new Map<string, number>();
        for (const p of s.payments) {
          if (!args.where.status.in.includes(p.status)) continue;
          if (args.where.invoiceId && (!p.invoiceId || !args.where.invoiceId.in.includes(p.invoiceId))) continue;
          if (args.where.contractId && !args.where.contractId.in.includes(p.contractId)) continue;
          const groupValue = key === "invoiceId" ? p.invoiceId : p.contractId;
          if (!groupValue) continue;
          groups.set(groupValue, (groups.get(groupValue) ?? 0) + p.amount);
        }
        return Array.from(groups.entries()).map(([groupValue, amount]) => ({
          [key]: groupValue,
          _sum: { amount }
        }));
      })
    },
    message: { findMany: messageFindMany },
    user: {
      findMany: vi.fn(async (args?: { where?: { role?: { code?: string } } }) =>
        s.users
          .filter((u) => !args?.where?.role?.code || u.role.code === args.where.role.code)
          .map((u) => ({ id: u.id }))
      ),
      findFirst: vi.fn(async (args?: { where?: { employeeNo?: string } }) => {
        if (!s.loginUser) return null;
        if (args?.where?.employeeNo && args.where.employeeNo !== s.loginUser.employeeNo) return null;
        return { ...s.loginUser };
      }),
      update: vi.fn(async (args: {
        where: { id: string };
        data: { failedLoginCount?: number; lastFailedLoginAt?: Date; lockedUntil?: Date | null };
      }) => {
        if (s.loginUser && s.loginUser.id === args.where.id) {
          s.loginUser = { ...s.loginUser, ...args.data };
        }
        return s.loginUser;
      })
    },
    contractReviewLog: { findMany: vi.fn(async () => []) },
    attachment: { findMany: vi.fn(async () => []) },
    certificateExpiryNotice: {
      create: vi.fn(async (args: { data: { certificateId: string; threshold: number } }) => {
        s.certificateNotices.push(args.data);
        return args.data;
      })
    }
  };

  return {
    prisma: {
      ...txClient,
      employeeCertificate: {
        findMany: vi.fn(async (args: { where: { expiryDate: { gte: Date; lte: Date } } }) =>
          s.certs
            .filter((c) =>
              c.deletedAt === null &&
              c.expiryDate.getTime() >= args.where.expiryDate.gte.getTime() &&
              c.expiryDate.getTime() <= args.where.expiryDate.lte.getTime()
            )
            .map((c) => ({
              id: c.id,
              name: c.name,
              expiryDate: c.expiryDate,
              profile: { user: { id: c.userId, name: "员工", employeeNo: c.userId } }
            }))
        )
      },
      systemConfig: { findMany: vi.fn(async () => []) },
      invoiceDataQualityIssue: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: (tx: typeof txClient) => Promise<unknown>) => fn(txClient))
    }
  };
});

import { ensureConfigFresh } from "@/server/services/system/config";
import { evaluateNoInvoiceStatus, isInvoicePaymentGap } from "@/server/services/contract/linkage-checks";
import { shouldSendWithCooldown } from "@/server/jobs/notification-cooldown";
import { contractExpiringJob, invoiceOverdueJob } from "@/server/jobs/runner";
import { runCertificateExpiryCheck } from "@/server/jobs/certificate-expiry-check";
import { runDailyLinkageCheck } from "@/server/jobs/daily-linkage-check";
import { getContractOverview } from "@/server/services/contract/overview";
import { runContractRenewalRemind } from "@/server/jobs/contract-renewal-remind";
import { runMessageArchive } from "@/server/jobs/message-archive";
import { runMessageRecyclePurge } from "@/server/jobs/message-recycle-purge";
import { recordUserFail } from "@/server/auth/login-rate-limit";
import type { SessionUser } from "@/lib/types/session";

const NOW = new Date("2027-06-29T08:00:00.000Z");

function makeContract(overrides: Partial<MockContract> & { id: string }): MockContract {
  return {
    contractNo: `CT-${overrides.id}`,
    customerName: "客户",
    status: "ACTIVE",
    startDate: new Date(NOW.getTime() - 60 * DAY_MS),
    endDate: new Date(NOW.getTime() + 100 * DAY_MS),
    totalAmount: 100_000,
    ownerUserId: "u-owner",
    deletedAt: null,
    renewedFromId: null,
    ...overrides
  };
}

function makeInvoice(overrides: Partial<MockInvoice> & { id: string; contractId: string }): MockInvoice {
  const issueDate = new Date(NOW.getTime() - 40 * DAY_MS);
  return {
    invoiceNo: `INV-${overrides.id}`,
    customerName: "客户",
    status: "ISSUED",
    amount: 20_000,
    applyDate: issueDate,
    actualIssueDate: issueDate,
    dueDate: null,
    deletedAt: null,
    ...overrides
  };
}

beforeEach(() => {
  harness.state.cfg = new Map<string, unknown>(Object.entries(harness.defaults()));
  harness.state.contracts = [];
  harness.state.invoices = [];
  harness.state.payments = [];
  harness.state.messages = [];
  harness.state.certs = [];
  harness.state.users = [{ id: "u-finance", role: { code: "FINANCE" } }];
  harness.state.emitted = [];
  harness.state.certificateNotices = [];
  harness.state.loginUser = null;
  vi.mocked(ensureConfigFresh).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("参数消费点纯逻辑读取配置", () => {
  beforeEach(() => harness.state.cfg.set("reminder.cooldownDays", 14));

  it("未开票判定支持显式 thresholdDays 参数", () => {
    const now = new Date("2026-12-29T00:00:00+08:00");
    const start = new Date("2026-12-10T00:00:00+08:00"); // 19 天前
    expect(evaluateNoInvoiceStatus({ startDate: start, netInvoiced: 0, asOf: now, thresholdDays: 30 }).isOverdue).toBe(false);
    expect(evaluateNoInvoiceStatus({ startDate: start, netInvoiced: 0, asOf: now, thresholdDays: 10 }).isOverdue).toBe(true);
  });

  it("回款缺口天数支持 override", () => {
    const now = new Date("2026-12-29T00:00:00+08:00");
    const invDate = new Date("2026-12-10T00:00:00+08:00");
    const input = { status: "ACTIVE", invoicedAmount: 20000, paidAmount: 0, latestInvoiceDate: invDate };
    expect(isInvoicePaymentGap(input, now)).toBe(false);
    expect(isInvoicePaymentGap(input, now, 10)).toBe(true);
  });

  it("冷却天数从配置实时读取（改为 3 天后 5 天前的消息不拦截）", () => {
    const now = new Date("2026-12-29T00:00:00Z");
    const last = { sentAt: new Date("2026-12-24T00:00:00Z"), fingerprint: "NO_INVOICE_BASE" };
    expect(shouldSendWithCooldown(last, "NO_INVOICE_BASE", now)).toBe(false); // 默认 14 天冷却中
    harness.state.cfg.set("reminder.cooldownDays", 3);
    expect(shouldSendWithCooldown(last, "NO_INVOICE_BASE", now)).toBe(true); // 改成 3 天立即可发
  });

  it("未开票按东八区业务日严格执行 days > threshold（恰好 30 天 false，31 天 true）", () => {
    const noInvoiceBoundary = { startDate: new Date(NOW.getTime() - 30 * DAY_MS) };
    expect(evaluateNoInvoiceStatus({ ...noInvoiceBoundary, netInvoiced: 0, asOf: NOW, thresholdDays: 30 }).isOverdue).toBe(false);
    expect(evaluateNoInvoiceStatus({
      startDate: new Date(NOW.getTime() - 31 * DAY_MS), netInvoiced: 0, asOf: NOW, thresholdDays: 30,
    }).isOverdue).toBe(true);
    const noInvoiceYounger = { startDate: new Date(NOW.getTime() - 30 * DAY_MS + 1) };
    expect(evaluateNoInvoiceStatus({ ...noInvoiceYounger, netInvoiced: 0, asOf: NOW, thresholdDays: 30 }).isOverdue).toBe(false);

    const gapBoundary = {
      status: "ACTIVE",
      invoicedAmount: 20000,
      paidAmount: 0,
      latestInvoiceDate: new Date(NOW.getTime() - 30 * DAY_MS)
    };
    expect(isInvoicePaymentGap(gapBoundary, NOW)).toBe(true);
    expect(isInvoicePaymentGap(gapBoundary, NOW, 30)).toBe(true);
    const gapYounger = { ...gapBoundary, latestInvoiceDate: new Date(NOW.getTime() - 30 * DAY_MS + 1) };
    expect(isInvoicePaymentGap(gapYounger, NOW)).toBe(false);
    expect(isInvoicePaymentGap(gapYounger, NOW, 30)).toBe(false);
  });

  it("shouldSendWithCooldown 第 4 参优先于配置；last 为空恒 true；冷却内指纹变化仍 true", () => {
    const last = { sentAt: new Date(NOW.getTime() - 5 * DAY_MS), fingerprint: "BASE" };
    harness.state.cfg.set("reminder.cooldownDays", 3);
    expect(shouldSendWithCooldown(last, "BASE", NOW)).toBe(true);
    expect(shouldSendWithCooldown(last, "BASE", NOW, 10 * DAY_MS)).toBe(false);

    harness.state.cfg.set("reminder.cooldownDays", 14);
    expect(shouldSendWithCooldown(last, "BASE", NOW, 2 * DAY_MS)).toBe(true);
    expect(shouldSendWithCooldown(undefined, "BASE", NOW)).toBe(true);
    expect(shouldSendWithCooldown(undefined, "BASE", NOW, 90 * DAY_MS)).toBe(true);
    expect(shouldSendWithCooldown(last, "CHANGED", NOW)).toBe(true);
    expect(shouldSendWithCooldown(last, "CHANGED", NOW, 10 * DAY_MS)).toBe(true);
  });
});

describe("runner 业务提醒参数消费", () => {
  it("contract.expireRemindDays 自定义档位驱动合同到期扫描窗口与提醒", async () => {
    harness.state.cfg.set("contract.expireRemindDays", [15, 5]);
    const dayStart = new Date(NOW);
    dayStart.setHours(0, 0, 0, 0);
    const endIn = (days: number) => {
      const d = new Date(dayStart);
      d.setDate(d.getDate() + days);
      d.setHours(10, 0, 0, 0);
      return d;
    };
    harness.state.contracts = [
      makeContract({ id: "c15", endDate: endIn(15) }),
      makeContract({ id: "c5", endDate: endIn(5) }),
      makeContract({ id: "c30", endDate: endIn(30) })
    ];

    const r = await contractExpiringJob(NOW, [{ id: "u-admin" }]);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.scanned).toBe(2);
    expect(r.created).toBe(2);
    expect(harness.state.emitted.map((e) => e.payload.daysLeft).sort((a, b) => Number(a) - Number(b))).toEqual([5, 15]);
  });

  it("invoice.overdueRemindDays 自定义天数驱动发票逾期 cutoff", async () => {
    harness.state.cfg.set("invoice.overdueRemindDays", 10);
    harness.state.contracts = [makeContract({ id: "c-inv" })];
    harness.state.invoices = [
      makeInvoice({ id: "inv-old", contractId: "c-inv", amount: 1000, actualIssueDate: new Date(NOW.getTime() - 15 * DAY_MS) }),
      makeInvoice({ id: "inv-new", contractId: "c-inv", amount: 1000, actualIssueDate: new Date(NOW.getTime() - 5 * DAY_MS) })
    ];

    const r = await invoiceOverdueJob(NOW, [{ id: "u-admin" }]);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.scanned).toBe(1);
    expect(r.created).toBe(1);
    expect(harness.state.emitted).toHaveLength(1);
    expect(harness.state.emitted[0]?.payload.invoiceId).toBe("inv-old");
  });
});

describe("certificate.expireRemindDays 消费", () => {
  it("证书提醒档位与最大查询 horizon 同步读取配置", async () => {
    harness.state.cfg.set("certificate.expireRemindDays", [45, 10]);
    harness.state.certs = [
      { id: "cert-mid", name: "证 1", expiryDate: new Date(NOW.getTime() + 20 * DAY_MS), deletedAt: null, userId: "u1" },
      { id: "cert-far", name: "证 2", expiryDate: new Date(NOW.getTime() + 40 * DAY_MS), deletedAt: null, userId: "u2" }
    ];

    const r = await runCertificateExpiryCheck(NOW);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.scanned).toBe(2);
    expect(r.sent).toBe(2);
    expect(harness.state.emitted.map((e) => e.entityKey).sort()).toEqual([
      "CERTIFICATE_EXPIRING:cert-far:45",
      "CERTIFICATE_EXPIRING:cert-mid:45"
    ]);
    expect(harness.state.certificateNotices.map((n) => n.threshold).sort((a, b) => a - b)).toEqual([45, 45]);
  });
});

describe("linkage 与 cooldown 参数在联动 job 和 overview 中消费", () => {
  it("daily-linkage-check 用 linkage.noInvoiceDays 判定未开票", async () => {
    harness.state.cfg.set("linkage.noInvoiceDays", 10);
    harness.state.contracts = [
      makeContract({ id: "c-ni", startDate: new Date(NOW.getTime() - 15 * DAY_MS) })
    ];

    const r = await runDailyLinkageCheck(NOW);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.created).toBe(1);
    expect(harness.state.emitted.map((e) => e.type)).toEqual(["LINKAGE_NO_INVOICE"]);
  });

  it("daily-linkage-check 用 linkage.invoicePaymentGapDays 判定回款缺口", async () => {
    harness.state.cfg.set("linkage.invoicePaymentGapDays", 10);
    harness.state.contracts = [
      makeContract({ id: "c-gap", startDate: new Date(NOW.getTime() - 40 * DAY_MS) })
    ];
    harness.state.invoices = [
      makeInvoice({ id: "inv-gap", contractId: "c-gap", amount: 20_000, actualIssueDate: new Date(NOW.getTime() - 15 * DAY_MS) })
    ];

    const r = await runDailyLinkageCheck(NOW);
    expect(r.created).toBe(1);
    expect(harness.state.emitted.map((e) => e.type)).toEqual(["LINKAGE_INVOICE_PAYMENT_GAP"]);
  });

  it("daily-linkage-check 冷却缩短到 3 天后 5 天前的同指纹消息不再拦截", async () => {
    harness.state.cfg.set("reminder.cooldownDays", 3);
    harness.state.contracts = [
      makeContract({ id: "c-short-cd", startDate: new Date(NOW.getTime() - 50 * DAY_MS) })
    ];
    harness.state.messages = [{
      type: "LINKAGE_NO_INVOICE",
      receiverUserId: "u-owner",
      link: { kind: "contract", id: "c-short-cd" },
      entityKey: "LINKAGE_NO_INVOICE:c-short-cd:20270624:NO_INVOICE_BASE",
      createdAt: new Date(NOW.getTime() - 5 * DAY_MS)
    }];

    const r = await runDailyLinkageCheck(NOW);
    expect(r.created).toBe(1);
  });

  it("daily-linkage-check 冷却延长到 40 天时回溯窗口同步扩大（35 天前消息仍抑制重发）", async () => {
    harness.state.cfg.set("reminder.cooldownDays", 40);
    harness.state.contracts = [
      makeContract({ id: "c-long-cd", startDate: new Date(NOW.getTime() - 60 * DAY_MS) })
    ];
    harness.state.messages = [{
      type: "LINKAGE_NO_INVOICE",
      receiverUserId: "u-owner",
      link: { kind: "contract", id: "c-long-cd" },
      entityKey: "LINKAGE_NO_INVOICE:c-long-cd:20270525:NO_INVOICE_BASE",
      createdAt: new Date(NOW.getTime() - 35 * DAY_MS)
    }];

    const r = await runDailyLinkageCheck(NOW);
    expect(r.created).toBe(0);
    expect(harness.state.emitted).toHaveLength(0);
  });

  it("overview warnings 使用配置天数与同一个 warnNow", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    harness.state.cfg.set("linkage.noInvoiceDays", 10);
    harness.state.cfg.set("linkage.invoicePaymentGapDays", 10);
    const cNoInvoice = makeContract({ id: "c-ov-ni", startDate: new Date(NOW.getTime() - 15 * DAY_MS) });
    const cGap = makeContract({ id: "c-ov-gap", startDate: new Date(NOW.getTime() - 40 * DAY_MS) });
    harness.state.contracts = [cNoInvoice, cGap];
    harness.state.invoices = [
      makeInvoice({
        id: "inv-ov-gap",
        contractId: "c-ov-gap",
        amount: 20_000,
        applyDate: new Date(NOW.getTime() - 15 * DAY_MS),
        actualIssueDate: new Date(NOW.getTime() - 15 * DAY_MS)
      })
    ];
    const user: SessionUser = {
      id: "u-admin",
      employeeNo: "admin",
      name: "Admin",
      email: "admin@example.com",
      roleCode: "ADMIN",
      permissions: []
    };

    const ovNi = await getContractOverview(user, cNoInvoice.id);
    const ovGap = await getContractOverview(user, cGap.id);
    expect(ensureConfigFresh).toHaveBeenCalledTimes(2);
    expect(ovNi.warnings).toEqual({ noInvoice: true, invoicePaymentGap: false });
    expect(ovGap.warnings).toEqual({ noInvoice: false, invoicePaymentGap: true });
  });
});

describe("reminder.cooldownDays 在续签提醒中消费", () => {
  it("冷却缩短到 3 天后 5 天前的同指纹续签提醒可再发", async () => {
    harness.state.cfg.set("reminder.cooldownDays", 3);
    const endDate = new Date(NOW.getTime() - 50 * DAY_MS);
    harness.state.contracts = [makeContract({ id: "c-ren-short", endDate })];
    const fingerprint = `END_${endDate.toISOString().slice(0, 10)}`;
    harness.state.messages = [{
      type: "CONTRACT_RENEWAL_REMIND",
      receiverUserId: "u-owner",
      link: { kind: "contract", id: "c-ren-short" },
      entityKey: `CONTRACT_RENEWAL_REMIND:c-ren-short:20270624:${fingerprint}`,
      createdAt: new Date(NOW.getTime() - 5 * DAY_MS)
    }];

    const r = await runContractRenewalRemind(NOW);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.created).toBe(1);
  });

  it("冷却延长到 40 天时回溯窗口同步扩大（35 天前消息仍抑制重发）", async () => {
    harness.state.cfg.set("reminder.cooldownDays", 40);
    const endDate = new Date(NOW.getTime() - 50 * DAY_MS);
    harness.state.contracts = [makeContract({ id: "c-ren-long", endDate })];
    const fingerprint = `END_${endDate.toISOString().slice(0, 10)}`;
    harness.state.messages = [{
      type: "CONTRACT_RENEWAL_REMIND",
      receiverUserId: "u-owner",
      link: { kind: "contract", id: "c-ren-long" },
      entityKey: `CONTRACT_RENEWAL_REMIND:c-ren-long:20270525:${fingerprint}`,
      createdAt: new Date(NOW.getTime() - 35 * DAY_MS)
    }];

    const r = await runContractRenewalRemind(NOW);
    expect(r.created).toBe(0);
    expect(harness.state.emitted).toHaveLength(0);
  });
});

describe("消息留存参数每次执行实时读取且保留默认常量导出与 txOrClient", () => {
  type ArchiveRow = {
    id: string;
    receiverUserId: string;
    type: string;
    title: string;
    content: string;
    link: unknown;
    entityKey: string | null;
    readAt: Date | null;
    deletedAt: Date | null;
    createdAt: Date;
  };

  function makeArchiveFixture(readDaysAgoList: Array<number | null>, now: Date) {
    const rows: ArchiveRow[] = readDaysAgoList.map((days, idx) => ({
      id: `m-${idx}`,
      receiverUserId: "u-1",
      type: "PAYMENT_RECEIVED",
      title: `t-${idx}`,
      content: "c",
      link: null,
      entityKey: null,
      readAt: days === null ? null : new Date(now.getTime() - days * DAY_MS),
      deletedAt: null,
      createdAt: new Date(now.getTime() - 200 * DAY_MS)
    }));
    const created: unknown[] = [];
    const client = {
      message: {
        findMany: vi.fn(async (args: { where: { readAt: { not: null; lt: Date }; deletedAt: null } }) =>
          rows.filter((r) => r.deletedAt === null && r.readAt !== null && r.readAt.getTime() < args.where.readAt.lt.getTime())
        ),
        deleteMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => {
          const ids = new Set(args.where.id.in);
          let count = 0;
          for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            if (row && ids.has(row.id)) {
              rows.splice(i, 1);
              count++;
            }
          }
          return { count };
        })
      },
      messageArchive: {
        createMany: vi.fn(async (args: { data: unknown[] }) => {
          created.push(...args.data);
          return { count: args.data.length };
        })
      }
    };
    const txOrClient = {
      ...client,
      $transaction: vi.fn(async (fn: (tx: typeof client) => Promise<unknown>) => fn(client))
    };
    return { txOrClient: txOrClient as unknown as PrismaClient, rows, created };
  }

  it("runMessageArchive 每次读取 message.archiveAfterReadDays 并透传 txOrClient，导出默认常量 90", async () => {
    harness.state.cfg.set("message.archiveAfterReadDays", 10);
    const fixture = makeArchiveFixture([15, 5, null], NOW);
    const r = await runMessageArchive(NOW, fixture.txOrClient);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.afterDays).toBe(10);
    expect(r.archived).toBe(1);
    expect(fixture.rows.map((row) => row.id)).toEqual(["m-1", "m-2"]);

    fixture.rows.length = 0;
    fixture.rows.push({
      id: "m-8",
      receiverUserId: "u-1",
      type: "PAYMENT_RECEIVED",
      title: "t",
      content: "c",
      link: null,
      entityKey: null,
      readAt: new Date(NOW.getTime() - 20 * DAY_MS),
      deletedAt: null,
      createdAt: new Date(NOW.getTime() - 200 * DAY_MS)
    });
    harness.state.cfg.set("message.archiveAfterReadDays", 30);
    const r2 = await runMessageArchive(NOW, fixture.txOrClient);
    expect(r2.afterDays).toBe(30);
    expect(r2.archived).toBe(0);

    const mod = await import("@/server/jobs/message-archive");
    expect((mod as { DEFAULT_AFTER_DAYS?: number }).DEFAULT_AFTER_DAYS).toBe(90);
  });

  it("runMessageRecyclePurge 每次读取 message.purgeDeletedAfterDays 并保留 txOrClient，导出默认常量 30", async () => {
    harness.state.cfg.set("message.purgeDeletedAfterDays", 10);
    const now = NOW;
    const rows = [
      { id: "del-15", deletedAt: new Date(now.getTime() - 15 * DAY_MS), type: "PAYMENT_RECEIVED", receiverUserId: "u-1" },
      { id: "del-5", deletedAt: new Date(now.getTime() - 5 * DAY_MS), type: "PAYMENT_RECEIVED", receiverUserId: "u-1" },
      { id: "inbox", deletedAt: null as Date | null, type: "PAYMENT_RECEIVED", receiverUserId: "u-1" }
    ];
    const client = {
      message: {
        findMany: vi.fn(async (args: { where: { deletedAt: { not: null; lt: Date } } }) =>
          rows.filter((r) => r.deletedAt !== null && r.deletedAt.getTime() < args.where.deletedAt.lt.getTime())
        ),
        deleteMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => {
          const ids = new Set(args.where.id.in);
          let count = 0;
          for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            if (row && ids.has(row.id)) {
              rows.splice(i, 1);
              count++;
            }
          }
          return { count };
        })
      }
    };
    const txOrClient = {
      ...client,
      $transaction: vi.fn(async (fn: (tx: typeof client) => Promise<unknown>) => fn(client))
    } as unknown as PrismaClient;

    const r = await runMessageRecyclePurge(NOW, txOrClient);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(r.afterDays).toBe(10);
    expect(r.purged).toBe(1);
    expect(rows.map((row) => row.id)).toEqual(["del-5", "inbox"]);

    const mod = await import("@/server/jobs/message-recycle-purge");
    expect((mod as { DEFAULT_AFTER_DAYS?: number }).DEFAULT_AFTER_DAYS).toBe(30);
  });
});

describe("登录失败锁定阈值与锁定时长参数消费", () => {
  it("默认配置下第 5 次锁 15 分钟、第 6 次锁 60 分钟（与旧行为逐毫秒一致）", async () => {
    const now = new Date("2027-06-29T08:00:00.000Z");
    harness.state.loginUser = {
      id: "u-login",
      employeeNo: "u001",
      failedLoginCount: 4,
      lastFailedLoginAt: new Date(now.getTime() - MINUTE_MS),
      lockedUntil: null
    } satisfies LoginUserRow;

    const fifth = await recordUserFail("u001", now);
    expect(fifth.locked).toBe(true);
    expect(fifth.failedCount).toBe(5);
    expect(fifth.lockedUntil?.getTime()).toBe(now.getTime() + 15 * MINUTE_MS);

    const next = new Date(now.getTime() + MINUTE_MS);
    const sixth = await recordUserFail("u001", next);
    expect(ensureConfigFresh).toHaveBeenCalled();
    expect(sixth.locked).toBe(true);
    expect(sixth.failedCount).toBe(6);
    expect(sixth.lockedUntil?.getTime()).toBe(next.getTime() + 60 * MINUTE_MS);
  });

  it("security.userMaxFails 与 security.userLockMinutes 自定义后按新阈值/锁定时长生效", async () => {
    harness.state.cfg.set("security.userMaxFails", 3);
    harness.state.cfg.set("security.userLockMinutes", 20);
    const now = new Date("2027-06-29T08:00:00.000Z");
    harness.state.loginUser = {
      id: "u-login",
      employeeNo: "u001",
      failedLoginCount: 1,
      lastFailedLoginAt: new Date(now.getTime() - MINUTE_MS),
      lockedUntil: null
    };

    const second = await recordUserFail("u001", now);
    expect(second.failedCount).toBe(2);
    expect(second.locked).toBe(false);

    const third = await recordUserFail("u001", new Date(now.getTime() + MINUTE_MS));
    expect(third.failedCount).toBe(3);
    expect(third.locked).toBe(true);
    expect(third.lockedUntil?.getTime()).toBe(now.getTime() + MINUTE_MS + 20 * MINUTE_MS);

    const fourthNow = new Date(now.getTime() + 2 * MINUTE_MS);
    const fourth = await recordUserFail("u001", fourthNow);
    expect(fourth.failedCount).toBe(4);
    expect(fourth.locked).toBe(true);
    expect(fourth.lockedUntil?.getTime()).toBe(fourthNow.getTime() + 80 * MINUTE_MS);
  });

  it("加重锁定下限为 60 分钟（lockMinutes=10 时第 4 次仍锁 60 分钟）", async () => {
    harness.state.cfg.set("security.userMaxFails", 3);
    harness.state.cfg.set("security.userLockMinutes", 10);
    const now = new Date("2027-06-29T08:00:00.000Z");
    harness.state.loginUser = {
      id: "u-login",
      employeeNo: "u001",
      failedLoginCount: 3,
      lastFailedLoginAt: new Date(now.getTime() - MINUTE_MS),
      lockedUntil: new Date(now.getTime() + 10 * MINUTE_MS)
    };

    const fourth = await recordUserFail("u001", now);
    expect(fourth.failedCount).toBe(4);
    expect(fourth.lockedUntil?.getTime()).toBe(now.getTime() + 60 * MINUTE_MS);
  });
});
