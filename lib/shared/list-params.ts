// ProTable 搜索参数 → 列表/导出查询参数的纯转换 (无 React/浏览器依赖, 可单测)
// 背景: use-list-request 的 buildQuery 用 String(v) 序列化, dateRange 的 [start,end] 数组
// 会被拼成 "2026-01-01,2026-01-31" 这种后端不认识的脏值; boolean 开关会被拼成 "true"/缺省。
// 列表页 request 回调统一先用这里的 helper 拆成标量再发请求/存 searchRef (导出同源)。

/**
 * valueType:"dateRange" 给的是 [start, end] 元组; 拆成 from/to 两个标量字符串。
 * 非数组 / 数组内空串 / 非字符串一律丢弃 (清空筛选时 ProTable 可能给 undefined)。
 */
export function splitDateRangeValue(value: unknown): { from?: string; to?: string } {
  if (!Array.isArray(value)) return {};
  const [a, b] = value as unknown[];
  return {
    from: typeof a === "string" && a ? a : undefined,
    to: typeof b === "string" && b ? b : undefined
  };
}

/**
 * antd Switch 在 ProTable 搜索表单里给 true / undefined; 列表与导出统一序列化为
 * 显式 "true"/"false" 字符串, 避免后端 zod 收到缺省值时无法区分"未设置"与"显式关闭"。
 */
export function boolFlagParam(value: unknown): "true" | "false" {
  return value === true || value === "true" || value === "1" ? "true" : "false";
}

/** 返回删掉虚拟键 (dateRange / cascader 路径等) 后的新对象, 不修改入参。 */
export function stripKeys(
  params: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const out = { ...params };
  for (const k of keys) delete out[k];
  return out;
}
