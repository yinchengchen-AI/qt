export type DictGroup = 'editable' | 'system' | 'archived';

export type DictBinding = {
  model: 'customer' | 'contract' | 'employeeProfile';
  field: 'industry' | 'sourceChannel' | 'serviceType' | 'education' | 'contractType';
};

export type DictCategorySpec = {
  category: string;
  label: string;
  group: DictGroup;
  readonly: boolean;
  deprecated?: boolean;
  shape: 'table' | 'tree';
  description: string;
  readonlyReason?: string;
  binding?: DictBinding;
};

const ENUM_REASON = '由系统枚举代码与后端 Zod 校验共同约束，修改代码枚举后自动同步展示，不支持页面编辑';

export const DICT_CATEGORY_SPECS: Record<string, DictCategorySpec> = {
  CUSTOMER_INDUSTRY: { category: 'CUSTOMER_INDUSTRY', label: '客户行业', group: 'editable', readonly: false, shape: 'table', description: '客户所属行业（客户新增/编辑表单与列表筛选），存值于 Customer.industry', binding: { model: 'customer', field: 'industry' } },
  CUSTOMER_SOURCE: { category: 'CUSTOMER_SOURCE', label: '客户来源', group: 'editable', readonly: false, shape: 'table', description: '客户获取渠道（客户表单与筛选），存值于 Customer.sourceChannel', binding: { model: 'customer', field: 'sourceChannel' } },
  SERVICE_TYPE: { category: 'SERVICE_TYPE', label: '服务类型', group: 'editable', readonly: false, shape: 'table', description: '业务合同服务类型（合同表单与筛选、统计报表），存值于 Contract.serviceType；LEGACY-* 前缀项为历史迁移数据', binding: { model: 'contract', field: 'serviceType' } },
  EDUCATION_LEVEL: { category: 'EDUCATION_LEVEL', label: '最高学历', group: 'editable', readonly: false, shape: 'table', description: '员工档案最高学历字段下拉，存值于 EmployeeProfile.education', binding: { model: 'employeeProfile', field: 'education' } },
  CONTRACT_TYPE: { category: 'CONTRACT_TYPE', label: '员工合同类型（员工档案）', group: 'editable', readonly: false, shape: 'table', description: '员工劳动合同性质（劳动/劳务/实习等），存值于 EmployeeProfile.contractType；非业务销售合同类型', binding: { model: 'employeeProfile', field: 'contractType' } },

  CUSTOMER_TYPE: { category: 'CUSTOMER_TYPE', label: '客户类型', group: 'system', readonly: true, shape: 'table', description: '客户类型（企业/政府等）', readonlyReason: ENUM_REASON },
  CUSTOMER_SCALE: { category: 'CUSTOMER_SCALE', label: '客户规模', group: 'system', readonly: true, shape: 'table', description: '客户规模（大/中/小/微）', readonlyReason: ENUM_REASON },
  CONTRACT_PAYMENT_METHOD: { category: 'CONTRACT_PAYMENT_METHOD', label: '合同付款方式', group: 'system', readonly: true, shape: 'table', description: '合同付款方式枚举', readonlyReason: ENUM_REASON },
  INVOICE_TYPE: { category: 'INVOICE_TYPE', label: '发票类型', group: 'system', readonly: true, shape: 'table', description: '发票类型枚举', readonlyReason: ENUM_REASON },
  PAYMENT_RECEIVE_METHOD: { category: 'PAYMENT_RECEIVE_METHOD', label: '收款方式', group: 'system', readonly: true, shape: 'table', description: '回款收款方式枚举', readonlyReason: ENUM_REASON },
  REVIEW_ACTION: { category: 'REVIEW_ACTION', label: '审批动作', group: 'system', readonly: true, shape: 'table', description: '审批动作代码枚举', readonlyReason: ENUM_REASON },
  CONTRACT_STATUS: { category: 'CONTRACT_STATUS', label: '合同状态', group: 'system', readonly: true, shape: 'table', description: '合同状态机状态（草稿/生效/完结）', readonlyReason: '由合同状态机代码驱动（DRAFT/ACTIVE/CLOSED），仅供查看' },
  INVOICE_STATUS: { category: 'INVOICE_STATUS', label: '开票状态', group: 'system', readonly: true, shape: 'table', description: '发票状态机状态', readonlyReason: '由发票状态机代码驱动（含作废/红冲），仅供查看' },
  PAYMENT_STATUS: { category: 'PAYMENT_STATUS', label: '回款状态', group: 'system', readonly: true, shape: 'table', description: '回款状态机状态', readonlyReason: '由回款状态机代码驱动，仅供查看' },
  REGION: { category: 'REGION', label: '行政区域', group: 'system', readonly: true, shape: 'tree', description: '全国省市区行政树', readonlyReason: '由区域同步迁移脚本统一管理，页面仅提供树形只读查看' },

  FOLLOW_METHOD: { category: 'FOLLOW_METHOD', label: '跟进方式', group: 'archived', readonly: true, deprecated: true, shape: 'table', description: '历史跟进功能遗留数据', readonlyReason: '客户跟进（FollowUp）功能已于 2026-06 下线，字典仅供历史查阅，不再支持维护' },
  FOLLOW_RESULT: { category: 'FOLLOW_RESULT', label: '跟进结果', group: 'archived', readonly: true, deprecated: true, shape: 'table', description: '历史跟进功能遗留数据', readonlyReason: '客户跟进（FollowUp）功能已于 2026-06 下线，字典仅供历史查阅，不再支持维护' }
};

export function getDictSpec(category: string): DictCategorySpec | undefined {
  return DICT_CATEGORY_SPECS[category];
}

export function isDictEditable(category: string): boolean {
  return DICT_CATEGORY_SPECS[category]?.group === 'editable';
}
