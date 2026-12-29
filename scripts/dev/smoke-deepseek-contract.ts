// 真实 DeepSeek API 冒烟 (纯合成英文 PDF, 不发送任何真实业务数据, 不写业务表/缓存):
// 用法: npx tsx scripts/dev/smoke-deepseek-contract.ts --confirm-paid
import "dotenv/config";
import { prisma } from "@/server/db/prisma";
import { requestOcrText } from "@/server/services/ai/ocr";
import { buildExtractionPromptUserContent, DOCUMENT_SYSTEM_PROMPT, loadActiveServiceOptions, formatDocumentBlock, parseContractExtraction } from "@/server/services/ai/contract-extract";
import { AI_FEATURE, callAiChat } from "@/server/services/ai/client";
import { parseReviewModelOutput } from "@/server/services/ai/contract-review";
import type { FactMap } from "@/server/services/ai/grounding";
function buildSyntheticPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = ["BT", "/F1 10 Tf", "42 790 Td", "14 TL", ...lines.map((l, i) => i === 0 ? `(${esc(l)}) Tj` : `T* (${esc(l)}) Tj`), "ET"].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}
async function main() {
  if (!process.argv.includes("--confirm-paid")) {
    console.log("跳过真实付费 API 冒烟；确认执行请追加 --confirm-paid（只发送纯合成 PDF）。");
    return;
  }
  const dbHost = new URL(process.env.DATABASE_URL!).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) throw new Error(`安全护栏：smoke 只允许本地数据库，当前 host=${dbHost}`);
  if (!process.env.DEEPSEEK_API_KEY) throw new Error("本地 .env 未配置 DEEPSEEK_API_KEY");
  const pdf = buildSyntheticPdf([
    "SYNTHETIC TEST CONTRACT - NO REAL CUSTOMER DATA",
    "Contract No: QT-SMOKE-2026-001",
    "Title: Annual Safety Consultation Contract",
    "Party A (Client): Example Bright Manufacturing Ltd",
    "Party B (Provider): Hangzhou Qitai Safety Technology Co Ltd",
    "Signing Date: 2026-03-08",
    "Service Start Date: 2026-04-01",
    "Service End Date: 2027-03-31",
    "Total Contract Price (Tax Inclusive, CNY): 50,000.00",
    "VAT Rate: 6%",
    "Payment Terms: 30% within 10 days after signing; 70% after written acceptance.",
    "Renewal Clause: This contract renews automatically for one year unless terminated 30 days in advance."
  ]);
  console.log("[1/3] 调用生产 requestOcrText 识别 1 页合成 PDF...");
  const ocr = await requestOcrText("system", pdf, "application/pdf", "smoke-contract.pdf");
  if (ocr.pageCount !== 1 || !ocr.pages[0]?.text.includes("50,000")) throw new Error("OCR 未识别出预期合同页内容");
  console.log("    OCR 成功:", { pageCount: ocr.pageCount, chars: ocr.pages[0]!.text.length });
  const services = await loadActiveServiceOptions();
  const codes = services.map((s) => s.code);
  console.log("[2/3] 调用生产 Flash 非思考要素提取 + 证据核验...");
  const t1 = Date.now();
  const ext = await callAiChat({
    feature: AI_FEATURE.CONTRACT_EXTRACT,
    profile: "EXTRACT",
    userId: "system",
    cacheScope: "smoke-synthetic",
    cacheResult: false,
    payload: { smoke: "synthetic-v1" },
    messages: [
      { role: "system", content: DOCUMENT_SYSTEM_PROMPT },
      { role: "user", content: buildExtractionPromptUserContent(ocr.pages, services) }
    ],
    parse: (c) => parseContractExtraction(c, ocr.pages, codes)
  });
  const ex = ext.result;
  console.log("    要素提取成功:", {
    model: ext.model, ms: Date.now() - t1,
    contractNo: ex.contractNo?.value ?? null, totalAmount: ex.totalAmount?.value ?? null,
    taxRate: ex.taxRatePercent?.value ?? null, basis: ex.amountBasis.value,
    signDate: ex.signDate?.value ?? null, endDate: ex.endDate?.value ?? null,
    serviceTypeCode: ex.serviceTypeCode?.value ?? null, paymentCadence: ex.paymentCadence.value, renewalMode: ex.renewal?.mode ?? null
  });
  const facts: FactMap = {
    SYS_TOTAL_AMOUNT: { label: "系统含税合同额", valueText: "¥50,000.00" },
    INVOICE_PAYMENT_GAP: { label: "已开票未回款缺口", valueText: "¥50,000.00" },
    CUSTOMER_NAME: { label: "客户名称", valueText: ex.partyAName?.value ?? "Example Bright Manufacturing Ltd" },
    CONTRACT_TITLE: { label: "合同标题", valueText: ex.title?.value ?? "Annual Safety Consultation Contract" }
  };
  console.log("[3/3] 调用生产 Pro (low thinking) 研判 + 占位符/引文校验...");
  const t2 = Date.now();
  const review = await callAiChat({
    feature: AI_FEATURE.CONTRACT_REVIEW,
    profile: "REVIEW",
    userId: "system",
    cacheScope: "smoke-synthetic",
    cacheResult: false,
    payload: { smoke: "synthetic-review-v1" },
    messages: [
      { role: "system", content: DOCUMENT_SYSTEM_PROMPT },
      {
        role: "user",
        content: [
          formatDocumentBlock(ocr.pages),
          "",
          `事实目录: ${JSON.stringify(Object.entries(facts).map(([key, f]) => ({ key, label: f.label, valueText: f.valueText })))}`,
          "请输出 JSON，包含 summary (字符串模板)、focusPoints (2-4条 {title, detailTemplate, evidence:{page,quote}})、drafts (1-2条 {kind:PAYMENT|RENEWAL|INTERNAL, template})。",
          "summary/detailTemplate/template 中严禁写任何阿拉伯数字，所有金额/数值必须写成 {{fact:KEY}}。evidence.quote 必须逐字来自该页原文。",
          "JSON 示例: {\"summary\":\"合同额为 {{fact:SYS_TOTAL_AMOUNT}}\",\"focusPoints\":[{\"title\":\"回款\",\"detailTemplate\":\"缺口为 {{fact:INVOICE_PAYMENT_GAP}}\",\"evidence\":{\"page\":1,\"quote\":\"Payment Terms: 30% within 10 days after signing\"}}],\"drafts\":[{\"kind\":\"PAYMENT\",\"template\":\"请确认 {{fact:INVOICE_PAYMENT_GAP}} 付款安排\"}]}"
        ].join("\n")
      }
    ],
    parse: (c) => parseReviewModelOutput(c, ocr.pages, facts)
  });
  console.log("    研判成功:", {
    model: review.model, ms: Date.now() - t2,
    summary: review.result.summary,
    focusPoints: review.result.focusPoints.length,
    drafts: review.result.drafts.length
  });
  console.log("[OK] DeepSeek 真实链路 (OCR -> Flash 要素 -> Pro 研判) 全部通过");
}
main()
  .catch((e) => {
    console.error("[FAIL] smoke 失败:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
