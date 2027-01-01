import ExcelJS from "exceljs";

export const BANK_IMPORT_TEMPLATE_HEADERS = [
  "交易日期",
  "流水号",
  "金额",
  "借贷方向",
  "币种",
  "对方户名",
  "对方账号",
  "对方开户行",
  "本方账号",
  "摘要",
  "用途",
] as const;

/** 生成银行流水导入模板 xlsx：主 sheet 只有表头（防止未删示例直接误导入假流水），示例单独放示例 sheet。 */
export async function buildBankImportTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const main = wb.addWorksheet("银行流水");
  main.columns = BANK_IMPORT_TEMPLATE_HEADERS.map((h) => ({ header: h, key: h, width: 18 }));
  main.getRow(1).font = { bold: true };

  const sample = wb.addWorksheet("示例");
  sample.columns = BANK_IMPORT_TEMPLATE_HEADERS.map((h) => ({ header: h, key: h, width: 24 }));
  sample.getRow(1).font = { bold: true };
  sample.addRow(["2026-08-20", "EXAMPLE-IN-001", "10000.00", "贷", "CNY", "示例客户甲", "6222000000000001", "示例银行杭州分行", "OWN-ACCOUNT-01", "合同服务费", "示例收入（借贷方向填贷/收/IN）"]);
  sample.addRow(["2026-08-20", "EXAMPLE-OUT-001", "-500.00", "借", "CNY", "示例供应商乙", "6222000000000002", "示例银行宁波分行", "OWN-ACCOUNT-01", "采购款", "示例支出（负数或借方向自动识别为 OUT）"]);

  const help = wb.addWorksheet("填写说明");
  help.columns = [
    { header: "项目", key: "item", width: 22 },
    { header: "说明", key: "desc", width: 90 },
  ];
  help.getRow(1).font = { bold: true };
  const notes: Array<[string, string]> = [
    ["填写方式", "请只在「银行流水」工作表填写数据，第 1 行表头保持不动，删除说明文字后填写真实流水；「示例」与「填写说明」工作表不会被导入程序读取（程序读取第 1 个工作表）。"],
    ["交易日期", "支持 YYYY-MM-DD / YYYY/MM/DD / YYYYMMDD / Excel 日期单元格，以及 YYYY-MM-DD HH:mm:ss（按东八区时间解析）。"],
    ["金额与方向", "支持单独「金额」列 + 「借贷方向」（贷/收/IN 为收入 IN，借/付/OUT 为支出 OUT）；金额填负数或括号负数 (500) 也会识别为 OUT 支出且按正数绝对值存储；0 金额拒绝导入。"],
    ["借贷分列文件", "若银行导出为「贷方发生额/收入金额」与「借方发生额/支出金额」两列，可直接映射到模板「金额」「借贷方向」，或直接保留原列名上传（解析器兼容常见借贷分列）。"],
    ["本方账号", "多银行账户合并导入时建议填写「本方账号」（或在导入弹窗填写统一本方账号，弹窗值优先）；同一流水号在不同本方账号或不同方向下不会被误判重复。"],
    ["重复与上限", "按「本方账号 + 流水号 + 交易日期 + 金额 + 方向 + 币种」去重；单文件上限 5MB、单次最多 5000 行；支持 UTF-8 与 GBK 编码的 CSV/TXT。"],
  ];
  for (const [item, desc] of notes) help.addRow([item, desc]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
