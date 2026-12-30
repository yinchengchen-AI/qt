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
};
