import type { RoleCode } from "@/lib/types/enums";
import type { Action, Resource } from "@/lib/shared/permissions";

export type SessionUser = {
  id: string;
  employeeNo: string;
  name: string;
  email: string;
  roleCode: RoleCode;
  permissions: { resource: Resource; actions: Action[] }[];
  mustChangePassword?: boolean;
  /** 每次登录 +1 的会话版本号（session 回调写入），用于按登录会话去重一次性提醒。 */
  sessionVersion?: number;
};
