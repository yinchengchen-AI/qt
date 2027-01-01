// 银行流水交易日期解析：固定东八区墙钟，绝不依赖服务器本地时区。
// 纯模块（不依赖数据库或环境变量），方便跨 TZ 子进程直接单测。

type Ymd = { y: number; m: number; d: number };

function isValidYmd({ y, m, d }: Ymd): boolean {
  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function makeEast8(y: number, m: number, d: number, hh: number, mm: number, ss: number): Date {
  const s = `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(d)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}+08:00`;
  const date = new Date(s);
  if (Number.isNaN(date.getTime())) throw new Error(`交易日期格式无效 "${s}"`);
  return date;
}

/** 解析银行流水日期为 Date；纯日期取东八区 00:00，带时间无偏移取东八区墙钟，带 Z/offset 按绝对时刻。 */
export function parseBankTransactionDate(raw: unknown): Date {
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) throw new Error('交易日期格式无效 "Invalid Date"');
    return new Date(raw.getTime());
  }

  // Excel 日期序列号（约 20000..80000，5 位整数可带小数时间）
  if (typeof raw === "number" || (typeof raw === "string" && /^\d{5}(?:\.\d+)?$/.test(raw.trim()))) {
    const serial = typeof raw === "number" ? raw : Number(raw.trim());
    if (Number.isFinite(serial) && serial >= 20000 && serial <= 80000) {
      const utc = new Date(Math.round((serial - 25569) * 86400_000));
      return makeEast8(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate(), utc.getUTCHours(), utc.getUTCMinutes(), utc.getUTCSeconds());
    }
  }

  const s = raw == null ? "" : String(raw).trim();
  if (!s) throw new Error('交易日期格式无效 ""');

  const mDash = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(.*)$/.exec(s);
  const mCompact = /^(\d{4})(\d{2})(\d{2})(.*)$/.exec(s);
  const ymd: Ymd | null = mDash
    ? { y: Number(mDash[1]), m: Number(mDash[2]), d: Number(mDash[3]) }
    : mCompact
      ? { y: Number(mCompact[1]), m: Number(mCompact[2]), d: Number(mCompact[3]) }
      : null;
  const rest = mDash ? mDash[4]! : mCompact ? mCompact[4]! : "";

  if (ymd) {
    if (!isValidYmd(ymd)) {
      throw new Error(`交易日期无效 "${s}"`);
    }
    if (rest === "") {
      return makeEast8(ymd.y, ymd.m, ymd.d, 0, 0, 0);
    }

    // 显式时区后缀 (Z / z / +08:00 / +0800 / -05:00)
    const mTz = /^[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?\s*([zZ]|[+-]\d{2}:?\d{2})$/.exec(rest);
    if (mTz) {
      const hh = Number(mTz[1]);
      const mm = Number(mTz[2]);
      const ss = mTz[3] ? Number(mTz[3]) : 0;
      if (hh > 23 || mm > 59 || ss > 59) throw new Error(`交易日期无效 "${s}"`);
      const base = `${String(ymd.y).padStart(4, "0")}-${pad2(ymd.m)}-${pad2(ymd.d)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
      const frac = mTz[4] ? `.${mTz[4]}` : "";
      const tail = mTz[5]!;
      const normalizedTail = tail.toUpperCase() === "Z"
        ? "Z"
        : tail.length === 5
          ? `${tail.slice(0, 3)}:${tail.slice(3)}`
          : tail;
      const d = new Date(`${base}${frac}${normalizedTail}`);
      if (Number.isNaN(d.getTime())) throw new Error(`交易日期格式无效 "${s}"`);
      return d;
    }

    // 无时区时间：固定东八区墙钟
    const mLocal = /^[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(rest);
    if (mLocal) {
      const hh = Number(mLocal[1]);
      const mm = Number(mLocal[2]);
      const ss = mLocal[3] ? Number(mLocal[3]) : 0;
      if (hh > 23 || mm > 59 || ss > 59) throw new Error(`交易日期无效 "${s}"`);
      return makeEast8(ymd.y, ymd.m, ymd.d, hh, mm, ss);
    }
  }

  throw new Error(`交易日期格式无效 "${s}"`);
}
