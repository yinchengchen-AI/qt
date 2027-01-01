import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHeader } from "@/components/ui/page-header";

describe("PageHeader section 分支保持 Props 契约", () => {
  it("level=section 时同样渲染 subtitle、meta 与 actions（催收登记按钮不得被吞）", () => {
    const html = renderToStaticMarkup(
      createElement(PageHeader, {
        level: "section",
        title: "催收跟进记录 (0)",
        subtitle: "只追加记录",
        meta: createElement("span", null, "meta-badge"),
        actions: createElement("button", { type: "button" }, "登记催收跟进"),
      }),
    );
    expect(html).toContain("催收跟进记录 (0)");
    expect(html).toContain("只追加记录");
    expect(html).toContain("meta-badge");
    expect(html).toContain("登记催收跟进");
  });

  it("仅传 title 时输出标题且不产生多余操作区", () => {
    const html = renderToStaticMarkup(createElement(PageHeader, { level: "section", title: "关联合同" }));
    expect(html).toContain("关联合同");
    expect(html).not.toContain("<button");
  });
});
