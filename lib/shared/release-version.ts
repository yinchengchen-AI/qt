/**
 * 比较当前运行版本与更新日志版本是否一致。
 * 运行版本由 next.config.mjs 注入为 `<base>+<sha>.<MMDD>`，更新日志版本通常为 `vX.Y.Z`，
 * 因此比较前去掉首尾空白、前导 v/V 与 `+` 构建后缀，且两侧主版本段均非空才算匹配。
 */
export function isSameReleaseVersion(runningVersion: string, releaseVersion: string): boolean {
  const norm = (v: string) => v.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const a = norm(runningVersion);
  const b = norm(releaseVersion);
  return Boolean(a && b && a === b);
}
