import { createHash } from "node:crypto";
import type { OcrPage } from "./grounding";

export { cleanOcrPageText } from "./grounding";
export type { OcrPage } from "./grounding";

export function sha256TextPages(pages: OcrPage[]): string {
  const canonical = JSON.stringify(pages.map((p) => ({ page: p.page, text: p.text })));
  return createHash("sha256").update(canonical).digest("hex");
}
