import { prisma } from "@/server/db/prisma";
import { ApiError } from "@/server/http/api";
import { ERROR_CODES } from "@/lib/types/errors";
import type { SessionUser } from "@/lib/types/session";
import { requirePermission } from "@/server/auth/permissions";
import { RESOURCE, ACTION } from "@/lib/shared/permissions";
import type { ContractCreateInput, ContractUpdateInput } from "@/lib/validators/contract";

import {parseStatusList} from "@/server/auth/ownership";
import { buildRegionWhere } from "@/lib/shared/region";
import { getBillingStatus } from "@/lib/contract/billing";
import { Prisma } from "@prisma/client";
import { calcTaxBreakdown } from "@/lib/shared/money";
import { MONEY_TOLERANCE } from "@/lib/shared/money-tolerance";
import { INVOICE_LIMIT_COUNTED_STATUSES, INVOICE_ISSUED_AMOUNT_STATUSES } from "@/lib/invoice/amounts";
import { assertTrustedLegacyAttachments, resolveAttachmentSnapshots } from "@/server/services/attachment/snapshot";
import { softDelete } from "@/server/services/soft-delete";
import { audit } from "@/server/audit";
import { tryAutoPublish } from "./status";
import { assertContractEditable } from "./policy";
import { recordPrefillOutcome } from "@/server/services/ai/prefill-outcome";
import { runWithKickScope } from "@/server/notifications/kick-scope";
import { validateInstallmentPlanTotal } from "@/lib/contract/installment";

function assertDateOrder(start?: string | Date | null, end?: string | Date | null, label = "服务"): void {
  if (!start || !end) return;
  const s = new Date(start);
  const e = new Date(end);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return;
  if (e.getTime() <= s.getTime()) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${label}止期必须晚于起期`, 400);
  }
}


export async function listContracts(
  user: SessionUser,
  params: {
    page: number;
    pageSize: number;
    keyword?: string;
    status?: string;
    customerId?: string;
    // 客户区域 (省/市/区/镇街): 走 customer 关系过滤, 任一非空层参与过滤 (口径见 lib/shared/region.ts)
    province?: string;
    city?: string;
    district?: string;
    town?: string;
    // 含历史占位合同: 1/true 显示 legacy 0.01; 默认隐藏. 跟 statistics 保持一致始终排除
    includeLegacyZeroAmount?: boolean | string;
    // 是否需要 total: 默认 true; 导出等只消费 list 的场景传 false, 跳过白跑的 count (此时 total 固定为 0)
    countTotal?: boolean;
    // 负责人过滤: mine=true 时由路由层从 session 注入当前用户 id (客户端传他人 id 不生效);
    // 否则为列表"负责人"筛选传入的可选过滤条件 (读开放现状, 只是过滤不是归属判定)
    ownerUserId?: string;
    // 服务类型筛选: 等于匹配 (列表"服务类型"列同源字典 code)
    serviceType?: string;
  }
) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.READ);
  const { page, pageSize, keyword, status, customerId, province, city, district, town, includeLegacyZeroAmount, countTotal = true, ownerUserId, serviceType } = params;
  const includeLegacy = includeLegacyZeroAmount === true || includeLegacyZeroAmount === "true" || includeLegacyZeroAmount === "1";
  const statusList = parseStatusList(status);
  const regionWhere = buildRegionWhere({ province, city, district, town });
  const where: Prisma.ContractWhereInput = {
    // 默认排除 legacy 0.01 占位合同; 显式 includeLegacyZeroAmount=true 时全量
    ...(includeLegacy ? {} : { isLegacyZeroAmount: false }),
    // 读放开: SALES/EXPERT 可浏览全公司合同 (行级过滤仅统计/工作台口径保留), 写由 updateContract 显式守门
    deletedAt: null,
    ...(statusList ? { status: { in: statusList } } : {}),
    ...(customerId ? { customerId } : {}),
    // 负责人过滤: mine 场景由路由层注入 session 用户 id (强制), 列表筛选场景为可选条件
    ...(ownerUserId ? { ownerUserId } : {}),
    // 服务类型筛选 (读开放现状下的可选过滤条件, 不影响归属/软删/legacy 排除等其他分支)
    ...(serviceType ? { serviceType } : {}),
    // 客户区域: 多对一关系过滤, equals+insensitive 与客户列表同口径
    ...(regionWhere ? { customer: regionWhere } : {}),
    ...(keyword
      ? {
          OR: [
            { contractNo: { contains: keyword, mode: "insensitive" } },
            { title: { contains: keyword, mode: "insensitive" } },
            { customerName: { contains: keyword, mode: "insensitive" } },
            { customer: { name: { contains: keyword, mode: "insensitive" }, deletedAt: null } }
          ]
        }
      : {})
  };
  const [list, total] = await Promise.all([
    prisma.contract.findMany({
      where,
      orderBy: [{ signDate: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      // 带上客户省/市/区/镇街, 列表"客户区域"列与导出用; 一次 join 查询, 无 N+1
      include: { customer: { select: { province: true, city: true, district: true, town: true } } }
    }),
    // countTotal=false (导出) 时跳过白跑的 count; total 固定为 0, 调用方不得消费
    countTotal ? prisma.contract.count({ where }) : Promise.resolve(0)
  ]);

  // 批量聚合每张合同的已开票(含 RED_FLUSHED, 红冲对净 0)与已回款(Payment.status IN CONFIRMED,RECONCILED)
  // 避免 N+1;与 server/services/statistics/index.ts:18-30 语义一致
  // occupiedAgg 是 R-08 额度占用口径(INVOICE_LIMIT_COUNTED_STATUSES, 含 DRAFT/PENDING_FINANCE),
  // 供开票新建页前端提示"剩余可开票额度", 与服务端 createInvoice 的 R-08 校验口径一致;
  // invoicedAmount 只是展示口径(ISSUED+RED_FLUSHED), 两者不可混用
  const ids = list.map((c) => c.id);
  const [invoiceAgg, paymentAgg, occupiedAgg] = ids.length
    ? await Promise.all([
        prisma.invoice.groupBy({
          by: ["contractId"],
          where: { contractId: { in: ids }, status: { in: [...INVOICE_ISSUED_AMOUNT_STATUSES] }, deletedAt: null },
          _sum: { amount: true }
        }),
        prisma.payment.groupBy({
          by: ["contractId"],
          where: { contractId: { in: ids }, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
          _sum: { amount: true }
        }),
        prisma.invoice.groupBy({
          by: ["contractId"],
          where: { contractId: { in: ids }, status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] }, deletedAt: null },
          _sum: { amount: true }
        })
      ])
    : [[], [], []];
  const invoicedByContract = new Map(invoiceAgg.map((r) => [r.contractId, Number(r._sum.amount ?? 0)]));
  const paidByContract = new Map(paymentAgg.map((r) => [r.contractId, Number(r._sum.amount ?? 0)]));
  const occupiedByContract = new Map(occupiedAgg.map((r) => [r.contractId, Number(r._sum.amount ?? 0)]));

  // 批量回填负责人姓名 (ownerName), 列表/详情表头展示用; 避免 N+1
  const ownerIds = Array.from(new Set(list.map((c) => c.ownerUserId).filter(Boolean)));
  const owners = ownerIds.length
    ? await prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, employeeNo: true } })
    : [];
  const ownerById = new Map(owners.map((u) => [u.id, u]));

  const enriched = list.map((c) => {
    const invoicedAmount = invoicedByContract.get(c.id) ?? 0;
    const paidAmount = paidByContract.get(c.id) ?? 0;
    const occupiedAmount = occupiedByContract.get(c.id) ?? 0;
    const owner = ownerById.get(c.ownerUserId);
    // customer 嵌套对象拍平成 customerProvince/City/District/Town, 不直接把嵌套结构透给前端
    const { customer, ...rest } = c;
    return {
      ...rest,
      customerProvince: customer.province,
      customerCity: customer.city,
      customerDistrict: customer.district ?? "",
      customerTown: customer.town ?? "",
      invoicedAmount,
      paidAmount,
      occupiedAmount,
      billingStatus: getBillingStatus(invoicedAmount, Number(c.totalAmount)),
      ownerName: owner?.name ?? "",
      ownerEmployeeNo: owner?.employeeNo ?? ""
    };
  });
  return { list: enriched, total, page, pageSize };
}


export async function getContract(user: SessionUser, id: string) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.READ);
  const c = await prisma.contract.findFirst({
    where: { id, deletedAt: null },
    include: {
      customer: {
        select: { contactName: true, contactPhone: true }
      },
      reviewLogs: {
        orderBy: { at: "asc" },
        include: {
          // reviewer 名字取出来,前端不用再 useUserName 单查
          // 这里不直接 include user 表,避免越权拿到 user;由 service 内做白名单投影
        }
      }
    }
  });
  if (!c) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  const occupiedAgg = await prisma.invoice.aggregate({
    where: { contractId: id, status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] }, deletedAt: null },
    _sum: { amount: true },
  });
  const occupiedAmount = Number(occupiedAgg._sum.amount ?? 0);
  // 投影负责人姓名,详情页头部展示; 跟 reviewer 走同一套"白名单投影"模式避免越权泄露其他 user 字段
  const owner = await prisma.user.findFirst({
    where: { id: c.ownerUserId, deletedAt: null },
    select: { id: true, name: true, employeeNo: true }
  });
  // 投影 reviewer 姓名(批量查避免 N+1),只返回 id + name
  const reviewerIds = Array.from(new Set(c.reviewLogs.map((l) => l.reviewerId).filter(Boolean)));
  const reviewers = reviewerIds.length
    ? await prisma.user.findMany({
        where: { id: { in: reviewerIds } },
        select: { id: true, name: true }
      })
    : [];
  const nameById = new Map(reviewers.map((u) => [u.id, u.name]));
  const customerContact = c.customer?.contactPhone
    ? `${c.customer.contactName ?? ""} ${c.customer.contactPhone}`.trim()
    : "";
  return {
    ...c,
    occupiedAmount,
    customerContact,
    ownerName: owner?.name ?? "",
    ownerEmployeeNo: owner?.employeeNo ?? "",
    reviewLogs: c.reviewLogs.map((l) => ({
      id: l.id,
      action: l.action,
      comment: l.comment,
      at: l.at,
      reviewerId: l.reviewerId,
      reviewerName: nameById.get(l.reviewerId) ?? ""
    }))
    // 合同结构化交付物 (JSON) 已下线, 详情 tab 内上传实际交付文件
  };
}

// 校验"签订人 / 负责人"等指派字段:用户必须存在、未软删、ACTIVE.
// 单独抽出来避免 createContract / updateContract 各自重复 3 行.

async function assertActiveUser(userId: string, label: string): Promise<void> {
  const u = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!u) throw new ApiError(ERROR_CODES.NOT_FOUND, `${label}不存在`, 404);
  if (u.status !== "ACTIVE") {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `${label}必须是启用状态员工`, 400);
  }
}

// Dictionary 兜底: 防止 zod 放行后写入任意/已停用 serviceType (create/update 共用;
// 编辑保留原 serviceType 原值放行, 变更或新建必须选启用项)
async function assertServiceTypeInDict(code: string, previousCode?: string): Promise<void> {
  const st = await prisma.dictionary.findUnique({ where: { category_code: { category: "SERVICE_TYPE", code } } });
  if (!st) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "服务类型不存在", 400);
  if (!st.isActive && code !== previousCode) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `服务类型「${st.label}」已停用，新建或变更时不可选用`, 400);
  }
}

// updateContract 审计 diff 的对比字段 (与事务内 locked select 对齐;
// status 迁移有专门审计 / attachments 快照噪声大, 均不在此 diff)
const CONTRACT_AUDIT_DIFF_FIELDS = [
  "contractNo", "title", "serviceType", "signDate", "startDate", "endDate",
  "totalAmount", "taxRate", "taxAmount", "amountExcludingTax",
  "paymentMethod", "ownerUserId", "signerId", "remark", "installmentPlan"
] as const;

// 审计载荷的 JSON 归一化: Decimal → 字符串, Date → ISO 字符串.
// 不经过这一步, audit() 的 redact 会把 Decimal/Date 当普通对象拆内部字段,
// Prisma 序列化 diff 时报 "could not serialize" 或存成失真的 {}.
function toAuditJson<T>(v: T): unknown {
  return JSON.parse(JSON.stringify(v));
}


export async function createContract(user: SessionUser, input: ContractCreateInput) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.CREATE);
  // Dictionary 兜底: 防止 zod 放行后写入任意 serviceType
  await assertServiceTypeInDict(input.serviceType);
  // (R-03 已删:客户无 status 概念, 不再校验"客户状态必须是 NEGOTIATING/SIGNED 才能建合同")
  const customer = await prisma.customer.findFirst({ where: { id: input.customerId, deletedAt: null } });
  if (!customer) throw new ApiError(ERROR_CODES.NOT_FOUND, "客户不存在", 404);
  // 校验签订人:前端不传时回退为当前 user;若显式传入,确保目标用户存在且未停用
  const signerId = input.signerId ?? user.id;
  await assertActiveUser(signerId, "签订人");
  // 校验负责人:
  //   - 仅 ADMIN 可显式指定他人为负责人 (代录/转交); 非 admin 显式传入与自己不同的
  //     ownerUserId 直接 422, 防止越权把合同挂到别人头上 (传入=自己等同默认, 放行)
  //   - 前端未传 → SALES/EXPERT 等"自然 owner = 创建人"角色: 默认 = 当前 user
  //                ADMIN: 默认沿用客户业务负责人 (customer.ownerUserId), 保留历史语义
  //   之前的"所有角色都沿用 customer.ownerUserId"会让 SALES-B 在别人的客户上建合同时,
  //   合同 owner 自动变成 SALES-A, 违反"合同 owner = 创建人"的直觉.
  if (input.ownerUserId !== undefined && user.roleCode !== "ADMIN" && input.ownerUserId !== user.id) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅管理员可指定其他员工作为合同负责人", 422);
  }
  const ownerUserId = input.ownerUserId
    ?? (user.roleCode === "ADMIN" ? customer.ownerUserId : user.id);
  await assertActiveUser(ownerUserId, "负责人");
  assertDateOrder(input.startDate, input.endDate);
  // 续签链路 (Phase 1.5): 源合同必须存在且未删除; 续签不改动源合同 (由既有自动完结/强关收尾)
  if (input.renewedFromId) {
    const source = await prisma.contract.findFirst({
      where: { id: input.renewedFromId, deletedAt: null },
      select: { id: true }
    });
    if (!source) throw new ApiError(ERROR_CODES.NOT_FOUND, "续签源合同不存在", 404);
  }
  // 合同编号唯一性:DB 上是部分唯一索引 WHERE "deletedAt" IS NULL, 软删合同不阻塞同号新建.
  // 活动行唯一性在这里显式预校验, 提前抛 422; 事务内 create 仍可能因并发竞态触发 P2002, 在下面 catch 兜底.
  const existingNo = await prisma.contract.findFirst({ where: { contractNo: input.contractNo, deletedAt: null } });
  if (existingNo) {
    throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `合同编号 ${input.contractNo} 已被使用`, 422);
  }
  assertTrustedLegacyAttachments(input.attachments ?? [], null);
  const installmentError = validateInstallmentPlanTotal(input.installmentPlan, input.totalAmount, { allowEmpty: false });
  if (installmentError) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, installmentError, 422);
  return runWithKickScope(() => prisma.$transaction(async (tx) => {
    const { taxAmount, amountExcludingTax } = calcTaxBreakdown(input.totalAmount, input.taxRate);
    let created;
    try {
      created = await tx.contract.create({
      data: {
        contractNo: input.contractNo,
        customerId: input.customerId,
        customerName: customer.name,
        title: input.title,
        serviceType: input.serviceType,
        signDate: new Date(input.signDate),
        startDate: new Date(input.startDate),
        endDate: new Date(input.endDate),
        totalAmount: input.totalAmount,
        taxRate: input.taxRate,
        taxAmount,
        amountExcludingTax,
        paymentMethod: input.paymentMethod,
        signerId,
        ownerUserId,
        remark: input.remark ?? null,
        renewedFromId: input.renewedFromId ?? null,
        installmentPlan: (input.installmentPlan ?? null) as Prisma.InputJsonValue,
        // 合同结构化交付物 (JSON) 已下线; 实际交付文件走 Attachment.isDeliverable
        status: "DRAFT",
        attachments: [] as unknown as Prisma.InputJsonValue,
        createdById: user.id,
        updatedById: user.id
      }
      });
    } catch (e) {
      // 并发场景: 预校验和 create 之间被另一笔创建抢了同号, 把它转成 422 而不是漏 500
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `合同编号 ${input.contractNo} 已被使用`, 422);
      }
      throw e;
    }
    // 解析附件并绑定(tmp -> contractId),把真实记录写回 JSON 快照
    if ((input.attachments ?? []).length > 0) {
      const attachments = await resolveAttachmentSnapshots(input.attachments ?? [], "Contract", created.id, tx, user.id);
      await tx.contract.update({ where: { id: created.id }, data: { attachments } });
    }
    // 自动化: 字段完整 + 至少 1 附件 → DRAFT 自动升 ACTIVE (在事务内, 失败时回滚)
    const publishResult = await tryAutoPublish(tx, created.id);
    // 审计: 记录创建动作与关键字段快照 (auto-publish 自身另有 CONTRACT_AUTO_PUBLISH 审计)
    await audit(tx, {
      actorId: user.id,
      action: "CONTRACT_CREATE",
      entity: "Contract",
      entityId: created.id,
      after: toAuditJson({
        contractNo: created.contractNo,
        title: created.title,
        customerId: created.customerId,
        totalAmount: created.totalAmount,
        taxRate: created.taxRate,
        status: publishResult === "PUBLISHED" ? "ACTIVE" : created.status,
        ownerUserId: created.ownerUserId,
        signerId: created.signerId,
        renewedFromId: created.renewedFromId
      })
    });
    return { id: created.id };
  })).then(async ({ id }) => {
    const createdRow = await prisma.contract.findUnique({ where: { id } });
    if (createdRow) {
      await recordPrefillOutcome({
        userId: user.id,
        taskId: input.aiProposalTaskId,
        appliedFields: input.aiAppliedFields,
        mode: "CREATE",
        targetContractId: createdRow.id,
        saved: createdRow as unknown as Record<string, unknown>
      });
    }
    return createdRow;
  });
}


export async function updateContract(user: SessionUser, id: string, input: ContractUpdateInput) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.UPDATE);
  // 无条件查找: 读放开后越权写必须显式 403 (而非 ownerEq 过滤出 404 掩盖存在性)
  const existing = await prisma.contract.findFirst({ where: { id, deletedAt: null } });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  // 写守门: SALES/EXPERT 只能改自己名下的合同 (非受限角色直接放行)
  assertContractEditable(user, existing);
  // 防御: 即使调用方通过某种方式传了 customerId / status,service 层也显式丢弃,
  // 防止 spread 时把这些字段写进 DB (signerId 不再丢弃: admin 可在编辑页变更签订人)
  const safeInput = { ...input } as Record<string, unknown>;
  delete safeInput.customerId;
  delete safeInput.status;
  delete safeInput.aiProposalTaskId;
  delete safeInput.aiAppliedFields;

  // Dictionary 兜底: PATCH 改 serviceType 时校验启用状态, 传原值允许保存
  if (input.serviceType !== undefined) {
    await assertServiceTypeInDict(input.serviceType, existing.serviceType);
  }
  // 负责人变更:
  //   - 仅 ADMIN 可把负责人变更为他人 (转交); 非 admin 显式传入与现值不同的
  //     ownerUserId 直接 422, 防止越权转交 (传入=现值是无害 no-op, 放行)
  //   - admin 变更时校验目标用户存在且 ACTIVE
  if (input.ownerUserId !== undefined && input.ownerUserId !== existing.ownerUserId) {
    if (user.roleCode !== "ADMIN") {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅管理员可变更合同负责人", 422);
    }
    await assertActiveUser(input.ownerUserId, "负责人");
  }
  // 签订人变更: 与负责人同口径 — 仅 ADMIN 可改为他人 (代录修正);
  // 非 admin 传入与现值不同的 signerId 直接 422 (传入=现值是无害 no-op, 放行)
  if (input.signerId !== undefined && input.signerId !== existing.signerId) {
    if (user.roleCode !== "ADMIN") {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, "仅管理员可变更合同签订人", 422);
    }
    await assertActiveUser(input.signerId, "签订人");
  }
  // 日期顺序校验(与编辑页一致:止期必须晚于起期)
  assertDateOrder(input.startDate ?? existing.startDate, input.endDate ?? existing.endDate);
  // 合同编号若变更需唯一性校验
  if (input.contractNo !== undefined && input.contractNo !== existing.contractNo) {
    const dup = await prisma.contract.findFirst({
      where: { contractNo: input.contractNo, deletedAt: null, NOT: { id } }
    });
    if (dup) {
      throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `合同编号 ${input.contractNo} 已被使用`, 422);
    }
  }
  const wasDraft = existing.status === "DRAFT";
  return runWithKickScope(() => prisma.$transaction(async (tx) => {
    // 用 UPDATE 先锁住合同行并重新读取当前值, 序列化并发总额调整,
    // 防止基于事务外快照的校验被覆盖(同时排除已软删行)
    const locked = await tx.contract.update({
      where: { id, deletedAt: null },
      data: { updatedAt: new Date() },
      select: {
        id: true, status: true, contractNo: true, title: true, serviceType: true,
        signDate: true, startDate: true, endDate: true,
        totalAmount: true, taxRate: true, taxAmount: true, amountExcludingTax: true,
        paymentMethod: true, ownerUserId: true, signerId: true, remark: true, installmentPlan: true, attachments: true,
      },
    });
    if (user.roleCode !== "ADMIN" && locked.status !== "DRAFT") {
      throw new ApiError(ERROR_CODES.ENTITY_IMMUTABLE, "当前状态不可修改", 403);
    }
    const planTouched = input.installmentPlan !== undefined;
    const effectivePlan = planTouched ? input.installmentPlan : locked.installmentPlan;
    const effectiveTotal = input.totalAmount !== undefined ? input.totalAmount : locked.totalAmount.toString();
    if (planTouched || (Array.isArray(effectivePlan) && effectivePlan.length > 0)) {
      const installmentError = validateInstallmentPlanTotal(effectivePlan, effectiveTotal, {
        allowEmpty: !planTouched && Array.isArray(effectivePlan) && effectivePlan.length === 0,
      });
      if (installmentError) throw new ApiError(ERROR_CODES.VALIDATION_FAILED, installmentError, 422);
    }

    // 税额重算必须以事务内 locked 行为基准: 并发 PATCH (A 改总额 / B 改税率) 时,
    // 事务外 existing 快照会让 totalAmount/taxRate/taxAmount/amountExcludingTax
    // 四者落库不一致
    let taxAmount = locked.taxAmount;
    let amountExcludingTax = locked.amountExcludingTax;
    if (input.totalAmount !== undefined || input.taxRate !== undefined) {
      const ta = input.totalAmount ?? locked.totalAmount;
      const tr = input.taxRate ?? locked.taxRate;
      const r = calcTaxBreakdown(ta, tr);
      taxAmount = r.taxAmount;
      amountExcludingTax = r.amountExcludingTax;
    }

    if (input.attachments !== undefined) assertTrustedLegacyAttachments(input.attachments, locked.attachments);
    const attachments = input.attachments !== undefined
      ? await resolveAttachmentSnapshots(input.attachments, "Contract", id, tx, user.id)
      : undefined;

    // 总额调小时, 校验已有发票/回款不超出新的合同总额 (0.01 元容差)
    if (input.totalAmount !== undefined) {
      const newTotal = new Prisma.Decimal(input.totalAmount.toString());
      const existingTotal = new Prisma.Decimal(locked.totalAmount.toString());
      if (newTotal.lessThan(existingTotal)) {
        const TOL = MONEY_TOLERANCE;
        const invoiced = await tx.invoice.aggregate({
          where: { contractId: id, status: { in: [...INVOICE_LIMIT_COUNTED_STATUSES] }, deletedAt: null },
          _sum: { amount: true },
        });
        const invoicedSum = new Prisma.Decimal(invoiced._sum.amount?.toString() ?? "0");
        if (invoicedSum.greaterThan(newTotal.plus(TOL))) {
          throw new ApiError(ERROR_CODES.INVOICE_OVER_LIMIT, "已开票/草稿金额超过新的合同总额", 422);
        }
        const paid = await tx.payment.aggregate({
          where: { contractId: id, status: { in: ["CONFIRMED", "RECONCILED"] }, deletedAt: null },
          _sum: { amount: true },
        });
        const paidSum = new Prisma.Decimal(paid._sum.amount?.toString() ?? "0");
        if (paidSum.greaterThan(newTotal.plus(TOL))) {
          throw new ApiError(ERROR_CODES.PAYMENT_OVER_CONTRACT, "已回款金额超过新的合同总额", 422);
        }
      }
    }

    try {
      const updated = await tx.contract.update({
      where: { id, deletedAt: null },
        data: {
          ...(safeInput as ContractUpdateInput),
          signDate: input.signDate ? new Date(input.signDate) : undefined,
          startDate: input.startDate ? new Date(input.startDate) : undefined,
          endDate: input.endDate ? new Date(input.endDate) : undefined,
          totalAmount: input.totalAmount,
          taxRate: input.taxRate,
          taxAmount,
          amountExcludingTax,
          installmentPlan: input.installmentPlan as Prisma.InputJsonValue,
          // 合同结构化交付物 (JSON) 已下线, PATCH 不再处理 deliverables 字段
          attachments,
          updatedById: user.id
        }
      });
      // 审计: before/after 只含本次实际变更的字段 (以 locked 行为 before 基准,
      // 与写入同事务快照; 状态迁移另有 CONTRACT_AUTO_PUBLISH 等专门审计, 不在此 diff)
      const diffBefore: Record<string, unknown> = {};
      const diffAfter: Record<string, unknown> = {};
      for (const f of CONTRACT_AUDIT_DIFF_FIELDS) {
        const b = locked[f] as unknown;
        const a = updated[f] as unknown;
        if (JSON.stringify(b ?? null) !== JSON.stringify(a ?? null)) {
          diffBefore[f] = toAuditJson(b ?? null);
          diffAfter[f] = toAuditJson(a ?? null);
        }
      }
      if (Object.keys(diffAfter).length > 0) {
        await audit(tx, {
          actorId: user.id,
          action: "CONTRACT_UPDATE",
          entity: "Contract",
          entityId: id,
          before: diffBefore,
          after: diffAfter
        });
      }
      // 自动化: PATCH 一次性补齐字段/附件时, DRAFT 也可能升 ACTIVE
      const publishResult = wasDraft ? await tryAutoPublish(tx, id) : ("SKIPPED" as const);
      return { updated, publishResult };
    } catch (e) {
      // 同 createContract: 并发把 contractNo 抢走时把 P2002 转 422
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new ApiError(ERROR_CODES.VALIDATION_FAILED, `合同编号 ${input.contractNo ?? ""} 已被使用`, 422);
      }
      throw e;
    }
  })).then(async ({ updated }) => {
    await recordPrefillOutcome({
      userId: user.id,
      taskId: input.aiProposalTaskId,
      appliedFields: input.aiAppliedFields,
      mode: "EDIT",
      targetContractId: id,
      saved: updated as unknown as Record<string, unknown>
    });
    return updated;
  });
}


// 状态机: 草稿(DRAFT) / 生效中(ACTIVE) / 已完结(CLOSED) 三个值.
// 入口: tryAutoPublish (DRAFT→ACTIVE, 字段完整+附件) / tryAutoClose (ACTIVE→CLOSED, R-07: 开票+回款双足额) /
//       publishContract (admin 强制 DRAFT→ACTIVE) /
//       closeContract (admin 强制 ACTIVE→CLOSED).
// 状态机不再审批; 业务自创建/维护, admin 兜底; 时间线上以 ContractReviewLog.action 区分自动/手动.

/**
 * 强制发布: admin 手动从 DRAFT 推到 ACTIVE.
 * 通常不需要, save 时已自动触发; 这里是兜底入口, 便于 admin 在字段/附件不满足自动条件时强制生效.
 */

const INVOICE_STATUS_LABELS: Record<string, string> = {
  DRAFT: "草稿",
  PENDING_FINANCE: "审批中",
  ISSUED: "已开具",
  REJECTED: "已驳回",
  VOIDED: "已作废",
  RED_FLUSHED: "已红冲",
};
const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PLANNED: "计划",
  PENDING_FINANCE: "待财务确认",
  CONFIRMED: "已确认",
  REJECTED: "已驳回",
  RECONCILED: "已对账",
  VOIDED: "已作废",
};

async function computeContractDeleteStats(db: Prisma.TransactionClient, contractId: string) {
  const [attCount, invGroups, payGroups] = await Promise.all([
    db.attachment.count({ where: { contractId, deletedAt: null } }),
    db.invoice.groupBy({
      by: ["status"],
      where: { contractId, deletedAt: null },
      _count: { _all: true },
    }),
    db.payment.groupBy({
      by: ["status"],
      where: { contractId, deletedAt: null },
      _count: { _all: true },
    }),
  ]);
  let draftInvoices = 0;
  let plannedPayments = 0;
  const blocking: Array<{ label: string; count: number }> = [];
  for (const g of invGroups) {
    if (g.status === "DRAFT") draftInvoices += g._count._all;
    else blocking.push({ label: `${INVOICE_STATUS_LABELS[g.status] ?? g.status}发票`, count: g._count._all });
  }
  for (const g of payGroups) {
    if (g.status === "PLANNED") plannedPayments += g._count._all;
    else blocking.push({ label: `${PAYMENT_STATUS_LABELS[g.status] ?? g.status}回款`, count: g._count._all });
  }
  return { attachments: attCount, draftInvoices, plannedPayments, blocking };
}

export type ContractDeletePrecheck = {
  attachments: number;
  draftInvoices: number;
  plannedPayments: number;
  blocking: Array<{ label: string; count: number }>;
  canDeleteDirectly: boolean;
  canCascadeDelete: boolean;
};

export async function getContractDeletePrecheck(
  user: SessionUser,
  id: string
): Promise<ContractDeletePrecheck> {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.DELETE);
  // 与 softDeleteContract 一致的 ADMIN 双守门 (合同删除业务限制, 非回收站权限硬编码)
  if (user.roleCode !== "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可删除合同", 403);
  }
  const existing = await prisma.contract.findFirst({
    where: { id, deletedAt: null },
    select: { id: true },
  });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  const s = await computeContractDeleteStats(prisma, id);
  const hasCascade = s.attachments + s.draftInvoices + s.plannedPayments > 0;
  return {
    ...s,
    canDeleteDirectly: !hasCascade && s.blocking.length === 0,
    canCascadeDelete: hasCascade && s.blocking.length === 0,
  };
}

export async function softDeleteContract(
  user: SessionUser,
  id: string,
  options?: { reason?: string; includeAttachments?: boolean; includeDrafts?: boolean }
) {
  requirePermission(user.roleCode, RESOURCE.CONTRACT, ACTION.DELETE);
  // 显式双检: 防止以后误改 ROLE_PERMISSIONS 表 (例如给 SALES 加了 DELETE) 而悄悄放权.
  // 合同软删是 admin-only 的高敏操作.
  if (user.roleCode !== "ADMIN") {
    throw new ApiError(ERROR_CODES.FORBIDDEN, "仅管理员可删除合同", 403);
  }
  // 加载审计 before 所需的 existing 状态(必须在事务外,因为 softDelete 内部不再读它)
  const existing = await prisma.contract.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, status: true, contractNo: true },
  });
  if (!existing) throw new ApiError(ERROR_CODES.NOT_FOUND, "合同不存在", 404);
  let stats = { attachments: 0, draftInvoices: 0, plannedPayments: 0 };
  return softDelete(user, {
    entity: "Contract",
    id,
    reason: options?.reason,
    findInTx: (tx, contractId) =>
      tx.contract.findFirst({
        where: { id: contractId, deletedAt: null },
        select: { id: true, deletedAt: true },
      }),
    updateInTx: (tx, contractId, deletedAt, actorId) =>
      tx.contract.update({
        where: { id: contractId },
        data: { deletedAt, updatedById: actorId },
        select: { id: true, deletedAt: true },
      }),
    preDeleteCheck: async (tx) => {
      const s = await computeContractDeleteStats(tx, id);
      stats = {
        attachments: s.attachments,
        draftInvoices: s.draftInvoices,
        plannedPayments: s.plannedPayments,
      };
      // 硬阻碍优先于一切级联勾选: 除 DRAFT 发票 / PLANNED 回款外的所有发票回款一律拒绝
      if (s.blocking.length > 0) {
        const desc = s.blocking.map((b) => `${b.label} ${b.count}`).join("、");
        throw new ApiError(
          ERROR_CODES.ENTITY_IMMUTABLE,
          `合同存在${desc}，不可删除（请走合同关闭流程）`,
          403
        );
      }
      if (!options?.includeAttachments && s.attachments > 0) {
        throw new ApiError(
          ERROR_CODES.CONFLICT,
          `合同下还有 ${s.attachments} 个附件，请确认是否一并删除`,
          409,
          {
            reason: "CASCADE_REQUIRED",
            attachments: s.attachments,
            draftInvoices: s.draftInvoices,
            plannedPayments: s.plannedPayments,
          }
        );
      }
      if (!options?.includeDrafts && (s.draftInvoices > 0 || s.plannedPayments > 0)) {
        throw new ApiError(
          ERROR_CODES.CONFLICT,
          `合同下还有 ${s.draftInvoices} 份草稿发票 / ${s.plannedPayments} 条回款计划，请确认是否一并删除`,
          409,
          {
            reason: "CASCADE_REQUIRED",
            attachments: s.attachments,
            draftInvoices: s.draftInvoices,
            plannedPayments: s.plannedPayments,
          }
        );
      }
    },
    cascadeInTx: async (tx, deletedAt) => {
      let cascadedAttachments = 0;
      let cascadedDraftInvoices = 0;
      let cascadedPlannedPayments = 0;
      if (options?.includeAttachments && stats.attachments > 0) {
        const atts = await tx.attachment.findMany({
          where: { contractId: id, deletedAt: null },
          select: { id: true },
        });
        const ids = atts.map((a) => a.id);
        if (ids.length > 0) {
          // Attachment 无 updatedById 列, 只写 deletedAt
          const r = await tx.attachment.updateMany({
            where: { id: { in: ids } },
            data: { deletedAt },
          });
          cascadedAttachments = r.count;
          await tx.contractOcrResult.deleteMany({ where: { attachmentId: { in: ids } } });
        }
      }
      if (options?.includeDrafts) {
        const ir = await tx.invoice.updateMany({
          where: { contractId: id, status: "DRAFT", deletedAt: null },
          data: { deletedAt, updatedById: user.id },
        });
        cascadedDraftInvoices = ir.count;
        const pr = await tx.payment.updateMany({
          where: { contractId: id, status: "PLANNED", deletedAt: null },
          data: { deletedAt, updatedById: user.id },
        });
        cascadedPlannedPayments = pr.count;
      }
      return { cascadedAttachments, cascadedDraftInvoices, cascadedPlannedPayments };
    },
    audit: {
      actorId: user.id,
      before: { status: existing.status, contractNo: existing.contractNo },
    },
  });
}


