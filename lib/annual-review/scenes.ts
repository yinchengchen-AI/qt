export type AnnualReviewSceneMeta = {
  key:
    | "intro"
    | "overview"
    | "monthly"
    | "customers"
    | "services"
    | "regions"
    | "teams"
    | "payment"
    | "aging"
    | "finale";
  eyebrow: string;
  title: string;
  durationMs: number;
};

/** 10 幕合计 116 秒；手动切幕、暂停、跳进度均不受此时长限制。 */
export function getAnnualReviewScenes(year: number): AnnualReviewSceneMeta[] {
  return [
    { key: "intro", eyebrow: "序章 · 年度启封", title: `${year} 年度经营答卷`, durationMs: 10_000 },
    { key: "overview", eyebrow: "第一章 · 年度总盘", title: "这一年，我们的核心答卷", durationMs: 12_000 },
    { key: "monthly", eyebrow: "第二章 · 月度脉搏", title: "十二个月，写下一年的节奏", durationMs: 12_000 },
    { key: "customers", eyebrow: "第三章 · 客户同行", title: "老朋友常相伴，新朋友共启程", durationMs: 12_000 },
    { key: "services", eyebrow: "第四章 · 服务版图", title: "专业多元，主业深耕", durationMs: 11_000 },
    { key: "regions", eyebrow: "第五章 · 区域深耕", title: "扎根本土，步履不停", durationMs: 11_000 },
    { key: "teams", eyebrow: "第六章 · 团队群像", title: "每一份成绩单，都来自并肩作战", durationMs: 12_000 },
    { key: "payment", eyebrow: "第七章 · 回款动能", title: "每一笔回款，都是前行的底气", durationMs: 11_000 },
    { key: "aging", eyebrow: "第八章 · 年末盘点", title: "盘点未收，为新一年蓄力", durationMs: 11_000 },
    { key: "finale", eyebrow: "终章 · 奔赴新程", title: `${year + 1}，我们一起再出发`, durationMs: 14_000 }
  ];
}
