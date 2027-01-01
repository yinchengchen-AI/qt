// 银行流水"分隔文本"解析（CSV / 从 Excel 直接复制的 TSV）。
// 前后端共用: 服务端用于 .csv 文件导入, 前端用于粘贴区解析。
// 约定: 第一行是表头（流水号 / 交易日期 / 金额 / ...）, 之后每行一条流水。

/** 按 CSV 规则拆一行（支持双引号包裹、"" 转义）; delim 支持逗号或制表符 */
export function splitDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** CSV/TXT Buffer 解码：去 UTF-8 BOM，先严格 UTF-8 解码，失败回退内置 GB18030（支持 GBK 银行导出文件）。 */
export function decodeStatementBuffer(buffer: Buffer): string {
  const hasUtf8Bom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const body = hasUtf8Bom ? buffer.subarray(3) : buffer;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("gb18030").decode(body).replace(/^\uFEFF/, "");
  }
}

/** 读取 parseDelimitedText / parseStatementFile 挂载的非枚举物理源行号。 */
export function getSourceRow(row: Record<string, unknown>, fallback: number): number {
  const raw = (row as { __sourceRow?: unknown }).__sourceRow;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function attachSourceRow(row: Record<string, unknown>, lineNumber: number): void {
  Object.defineProperty(row, "__sourceRow", { value: lineNumber, enumerable: false, configurable: true });
}

/**
 * 把 CSV/TSV 文本解析为 Record<表头, 单元格> 数组。
 * 自动识别分隔符: 表头含制表符按 TSV, 否则按逗号。
 * 返回空数组表示没有数据行。
 */
export function parseDelimitedText(text: string): Array<Record<string, unknown>> {
  const cleaned = text.replace(/^\uFEFF/, "");
  const rawLines = cleaned.split(/\r?\n/);
  const headerIdx = rawLines.findIndex((l) => l.trim().length > 0);
  if (headerIdx < 0) return [];
  const headerLine = rawLines[headerIdx]!;
  const delim = headerLine.includes("\t") ? "\t" : ",";
  const headers = splitDelimitedLine(headerLine, delim).filter((h) => h.length > 0);
  const rows: Array<Record<string, unknown>> = [];
  for (let i = headerIdx + 1; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (line.trim().length === 0) continue;
    const cells = splitDelimitedLine(line, delim);
    const row: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      row[h] = cells[i] ?? "";
    });
    attachSourceRow(row, i + 1);
    rows.push(row);
  }
  return rows;
}
