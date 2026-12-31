import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    DATABASE_URL: z.string().url(),
    NEXTAUTH_SECRET: z.string().min(32),
    NEXTAUTH_URL: z.string().url().optional(),
    APP_ENC_KEY_HEX: z.string().regex(/^[0-9a-fA-F]{64}$/).default("0".repeat(64)),
    // 对外 base URL；历史用于 getPublicBaseUrl() 拼链接（该 helper 当前无调用方）
    // - 开发环境:可省略,代码默认回落 NEXTAUTH_URL 或 http://localhost:3000
    // - 生产环境:必须显式配置(启动期 assertProductionConfig 强制非空校验，不因 helper 无调用而免除)
    APP_PUBLIC_URL: z.string().url().optional(),
    // cron 调用的共享密钥；生产环境必须设置
    CRON_SECRET: z.string().min(16).optional(),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    // MinIO / S3-compatible 对象存储(合同附件)
    // 留空字符串视为未配置;相关 API 会返回 503
    MINIO_ENDPOINT: z.string().min(1).optional(),
    MINIO_PORT: z.coerce.number().int().positive().optional(),
    MINIO_USE_SSL: z
      .string()
      .optional()
      .transform((v) => v === "true" || v === "1"),
    MINIO_ACCESS_KEY: z.string().min(1).optional(),
    MINIO_SECRET_KEY: z.string().min(1).optional(),
    MINIO_BUCKET: z.string().min(1).optional(),
    // 可选：当前仅用于 minio.ts 计算 PutBucketCors 允许的 Origin 白名单；附件下载走站内代理路径
    MINIO_PUBLIC_BASE_URL: z.string().url().optional(),
    // DeepSeek LLM (Phase 4b AI 风险分析); 留空 = 未配置, AI 端点降级 503
    // key 只在服务端使用 (spec §10), 不落库不前端可见
    DEEPSEEK_API_KEY: z.string().min(1).optional(),
    DEEPSEEK_BASE_URL: z.string().url().default("https://api.deepseek.com"),
    // deepseek-chat / deepseek-reasoner 旧别名已停止维护; 官方现行模型 ID 为 deepseek-flash / deepseek-v4-pro
    DEEPSEEK_MODEL: z.string().min(1).default("deepseek-flash"),
    DEEPSEEK_EXTRACT_MODEL: z.string().min(1).default("deepseek-flash"),
    DEEPSEEK_REVIEW_MODEL: z.string().min(1).default("deepseek-v4-pro"),
    DEEPSEEK_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    DEEPSEEK_PREFILL_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    DEEPSEEK_REVIEW_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    DEEPSEEK_BUSINESS_REPORT_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    AI_DAILY_COST_LIMIT_USD: z.coerce.number().positive().default(5),
  },
  client: {},
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    NEXTAUTH_URL: process.env.NEXTAUTH_URL,
    APP_ENC_KEY_HEX: process.env.APP_ENC_KEY_HEX,
    APP_PUBLIC_URL: process.env.APP_PUBLIC_URL,
    CRON_SECRET: process.env.CRON_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    MINIO_ENDPOINT: process.env.MINIO_ENDPOINT,
    MINIO_PORT: process.env.MINIO_PORT,
    MINIO_USE_SSL: process.env.MINIO_USE_SSL,
    MINIO_ACCESS_KEY: process.env.MINIO_ACCESS_KEY,
    MINIO_SECRET_KEY: process.env.MINIO_SECRET_KEY,
    MINIO_BUCKET: process.env.MINIO_BUCKET,
    MINIO_PUBLIC_BASE_URL: process.env.MINIO_PUBLIC_BASE_URL,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL,
    DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL,
    DEEPSEEK_EXTRACT_MODEL: process.env.DEEPSEEK_EXTRACT_MODEL,
    DEEPSEEK_REVIEW_MODEL: process.env.DEEPSEEK_REVIEW_MODEL,
    DEEPSEEK_ENABLED: process.env.DEEPSEEK_ENABLED,
    DEEPSEEK_PREFILL_ENABLED: process.env.DEEPSEEK_PREFILL_ENABLED,
    DEEPSEEK_REVIEW_ENABLED: process.env.DEEPSEEK_REVIEW_ENABLED,
    DEEPSEEK_BUSINESS_REPORT_ENABLED: process.env.DEEPSEEK_BUSINESS_REPORT_ENABLED,
    AI_DAILY_COST_LIMIT_USD: process.env.AI_DAILY_COST_LIMIT_USD,
  },
  // Docker 镜像构建期(next build 收集页面数据时会 import 路由模块)没有真实环境变量,
  // 构建阶段设 SKIP_ENV_VALIDATION=1 跳过校验;运行时(含容器)不设,保持 fail-fast。
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  emptyStringAsUndefined: true
});

// 启动时 fail-fast 校验:仅在生产环境强制关键配置
// 模块加载即执行一次(见下方 IIFE),失败立即抛错
let _startupChecked = false;
// 模块加载时立即执行一次生产环境校验;失败即抛错,防止部署到生产时仍带占位密钥运行
// (旧版只在首次 getPublicBaseUrl() 才检查,但首页/登录页等路径可能不调用它,占位值会一直存活)
if (!process.env.SKIP_ENV_VALIDATION) {
  try {
    assertProductionConfig();
  } catch (e) {
    // 仅在生产环境重抛;开发/测试时打印警告以免影响本地启 dev
    if (env.NODE_ENV === "production") throw e;
    console.warn("[env] 非生产环境,跳过启动期配置校验:", e instanceof Error ? e.message : e);
  }
}

export function assertProductionConfig(): void {
  if (_startupChecked) return;
  _startupChecked = true;
  if (process.env.SKIP_ENV_VALIDATION) return;
  if (env.NODE_ENV !== "production") return;
  const missing: string[] = [];
  if (!env.APP_PUBLIC_URL) missing.push("APP_PUBLIC_URL");
  if (!env.CRON_SECRET) missing.push("CRON_SECRET");
  if (!env.NEXTAUTH_URL) missing.push("NEXTAUTH_URL");
  // 拦截 .env.example 里的占位 NEXTAUTH_SECRET
  if (env.NEXTAUTH_SECRET.startsWith("please-change-me")) {
    throw new Error("NEXTAUTH_SECRET 仍是 .env.example 的占位值,生产前必须重生成");
  }
  // 拦截 .env.example 里的占位 APP_ENC_KEY_HEX(全 0)
  if (/^0+$/.test(env.APP_ENC_KEY_HEX)) {
    throw new Error("APP_ENC_KEY_HEX 仍是全 0 占位值,生产前必须生成随机 32 字节 hex");
  }
  if (missing.length > 0) {
    throw new Error(`生产环境缺少必需的环境变量: ${missing.join(", ")}`);
  }
}

// 解析最终对外 base URL(供站内信"查看详情"链接使用)
export function getPublicBaseUrl(): string {
  assertProductionConfig();
  return (env.APP_PUBLIC_URL ?? env.NEXTAUTH_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

// MinIO 是否完整配置(任一字段缺失即视为未启用);缺失时 API 路由返回 503
export function isMinioEnabled(): boolean {
  return Boolean(
    env.MINIO_ENDPOINT &&
      env.MINIO_PORT &&
      env.MINIO_ACCESS_KEY &&
      env.MINIO_SECRET_KEY &&
      env.MINIO_BUCKET
  );
}
