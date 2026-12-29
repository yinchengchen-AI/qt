import { ACTION, RESOURCE, type Action, type Resource } from "./permissions";

const ORDER: Array<{ path: string; resource: Resource }> = [
  { path: "/admin/system", resource: RESOURCE.SYSTEM_OPS },
  { path: "/admin/dictionaries", resource: RESOURCE.SYSTEM_CONFIG },
  { path: "/admin/operation-logs", resource: RESOURCE.OPERATION_LOG },
  { path: "/admin/trash", resource: RESOURCE.SYSTEM_DATA },
  { path: "/admin/ai-usage", resource: RESOURCE.AI_USAGE }
];

export function resolveAdminLanding(permissions: { resource: Resource; actions: Action[] }[]): string {
  for (const item of ORDER) {
    if (permissions.some((p) => p.resource === item.resource && p.actions.includes(ACTION.READ))) {
      return item.path;
    }
  }
  return "/dashboard";
}
