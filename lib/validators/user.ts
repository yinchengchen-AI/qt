import { z } from "zod";
import { employeeProfileUpdateSchema, isoDateOrDateTime } from "./employee-profile";
import { passwordSchema } from "./password";

export const userStatus = z.enum(["ACTIVE", "DISABLED"]);

export const userCreateSchema = z.object({
  employeeNo: z.string().trim().toLowerCase().min(1, "工号必填").max(40),
  name: z.string().trim().min(1, "姓名必填").max(40),
  email: z.string().trim().toLowerCase().email("邮箱格式错误").max(120),
  phone: z.string().max(20).optional().or(z.literal("")),
  roleId: z.string().min(1, "请选择角色"),
  departmentId: z.string().optional().or(z.literal("")),
  status: userStatus.default("ACTIVE")
});

export const userUpdateSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  email: z.string().trim().toLowerCase().email().max(120).optional(),
  phone: z.string().max(20).nullable().optional(),
  roleId: z.string().min(1).optional(),
  departmentId: z.string().nullable().optional(),
  status: userStatus.optional()
});

export const userListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  // max=1000: aging 页 / 客户列表页 / 部门详情页 的'负责人'下拉一次性加载
  // (pageSize=50/100/200), 普通列表默认 20。500 ~ 1000 足够未来增长。
  pageSize: z.coerce.number().int().min(1).max(1000).default(20),
  keyword: z.string().optional(),
  roleId: z.string().optional(),
  status: z.string().optional(),
  departmentId: z.string().optional()
});

export const userToggleStatusSchema = z.object({
  status: userStatus
});

// 管理员手动重置密码:≥8 字符且 UTF-8 编码不超过 72 字节(bcrypt 硬上限)
export const userResetPasswordSchema = z.object({
  password: passwordSchema
});

export const userWithProfileUpdateSchema = z.object({
  user: userUpdateSchema.optional(),
  profile: employeeProfileUpdateSchema.optional(),
  // 5 张子表(PR3 起)— 每次 PATCH 全量替换(全删全插)
  educations: z.array(z.object({
    school: z.string().min(1).max(200),
    major: z.string().max(200).optional().nullable(),
    degree: z.string().max(50).optional().nullable(),
    startDate: isoDateOrDateTime(),
    endDate: isoDateOrDateTime().optional().nullable(),
    isFullTime: z.boolean().optional(),
    remark: z.string().max(2000).optional().nullable()
  }).refine((v) => !v.endDate || new Date(v.startDate).getTime() <= new Date(v.endDate).getTime(), {
    message: "入学日期不能晚于毕业日期",
    path: ["endDate"]
  })).optional(),
  workExperiences: z.array(z.object({
    company: z.string().min(1).max(200),
    position: z.string().max(50).optional().nullable(),
    startDate: isoDateOrDateTime(),
    endDate: isoDateOrDateTime().optional().nullable(),
    leaveReason: z.string().max(200).optional().nullable(),
    referrer: z.string().max(50).optional().nullable(),
    remark: z.string().max(2000).optional().nullable()
  }).refine((v) => !v.endDate || new Date(v.startDate).getTime() <= new Date(v.endDate).getTime(), {
    message: "开始日期不能晚于结束日期",
    path: ["endDate"]
  })).optional(),
  certificates: z.array(z.object({
    name: z.string().min(1).max(200),
    number: z.string().max(100).optional().nullable(),
    issuer: z.string().max(200).optional().nullable(),
    issueDate: isoDateOrDateTime().optional().nullable(),
    expiryDate: isoDateOrDateTime().optional().nullable(),
    attachmentId: z.string().min(1).optional().nullable(),
    remark: z.string().max(2000).optional().nullable()
  }).refine((v) => !v.issueDate || !v.expiryDate || new Date(v.issueDate).getTime() <= new Date(v.expiryDate).getTime(), {
    message: "颁发日期不能晚于到期日期",
    path: ["expiryDate"]
  })).optional(),
  skills: z.array(z.object({
    name: z.string().min(1).max(100),
    level: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED"]).default("INTERMEDIATE"),
    obtainDate: isoDateOrDateTime().optional().nullable(),
    remark: z.string().max(2000).optional().nullable()
  })).optional(),
  emergencyContacts: z.array(z.object({
    name: z.string().min(1).max(50),
    relationship: z.enum(["父母", "配偶", "兄弟姐妹", "子女", "其他"]),
    phone: z.string().regex(/^(1[3-9]\d{9}|0\d{2,3}-?\d{7,8})$/, "电话格式不正确(手机号或座机)"),
    remark: z.string().max(500).optional().nullable()
  })).optional(),
  // 并发检测(PR3):客户端上次 GET 拿到的 updatedAt
  expectedUpdatedAt: z.string().optional()
});

export type UserCreateInput = z.infer<typeof userCreateSchema>;
export type UserUpdateInput = z.infer<typeof userUpdateSchema>;
export type UserResetPasswordInput = z.infer<typeof userResetPasswordSchema>;
export type UserWithProfileUpdateInput = z.infer<typeof userWithProfileUpdateSchema>;
