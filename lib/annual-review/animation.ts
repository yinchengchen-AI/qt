export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function easeOutCubic(value: number): number {
  const t = clamp01(value);
  return 1 - Math.pow(1 - t, 3);
}

/** 交错入场：所有元素在 t=1 时恰好都到终值，起始按 index 均匀错开。 */
export function staggerProgress(value: number, index: number, count: number): number {
  if (count <= 1) return easeOutCubic(value);
  const windowSpan = 0.55;
  const start = (Math.max(0, index) / (count - 1)) * (1 - windowSpan);
  return easeOutCubic((clamp01(value) - start) / windowSpan);
}

/** 按弧长比例截取折线，使折线绘制速度与进度严格成正比且末点平滑插值。 */
export function partialPolylinePoints(
  points: readonly { x: number; y: number }[],
  value: number
): { x: number; y: number }[] {
  const t = clamp01(value);
  if (points.length === 0 || t <= 0) return [];
  if (t >= 1 || points.length === 1) return points.map((p) => ({ ...p }));

  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const seg = Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
    lengths.push(seg);
    total += seg;
  }
  if (total === 0) return points.map((p) => ({ ...p }));

  const target = total * t;
  const out: { x: number; y: number }[] = [{ ...points[0]! }];
  let walked = 0;
  for (let i = 0; i < lengths.length; i++) {
    const seg = lengths[i]!;
    if (walked + seg >= target) {
      const remain = seg === 0 ? 0 : (target - walked) / seg;
      const from = points[i]!;
      const to = points[i + 1]!;
      out.push({
        x: from.x + (to.x - from.x) * remain,
        y: from.y + (to.y - from.y) * remain
      });
      return out;
    }
    out.push({ ...points[i + 1]! });
    walked += seg;
  }
  return out;
}
