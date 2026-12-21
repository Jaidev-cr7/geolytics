import { z } from 'zod';

const INSECURE_DEFAULT_SECRETS = new Set([
  'dev_session_secret_do_not_use_in_production_12345',
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'dev_internal_ml_service_token_12345',
  'change_me_session_secret_at_least_32_characters_long',
  'change_me_internal_ml_service_token_32_chars',
]);

function isPlaceholderSecret(val: string): boolean {
  const lower = val.trim().toLowerCase();
  if (!lower) return true;
  if (INSECURE_DEFAULT_SECRETS.has(lower)) return true;
  if (lower.startsWith('change_me') || lower.startsWith('dev_') || lower.startsWith('replace_me')) {
    return true;
  }
  // Reject trivial repeating-character keys like 0000... or aaaa...
  if (new Set(lower.split('')).size <= 2) return true;
  return false;
}

const boolFlag = (defaultValue: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined) return defaultValue;
      if (typeof v === 'boolean') return v;
      return v.toLowerCase() === 'true' || v === '1';
    });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().min(1).default('postgresql://geolytics:geolytics@localhost:5432/geolytics?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  SESSION_SECRET: z.string().min(16).default('dev_session_secret_do_not_use_in_production_12345'),
  MASTER_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'MASTER_ENCRYPTION_KEY must be a 64-char hex string (32 bytes)')
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  ML_SERVICE_TOKEN: z.string().min(16).default('dev_internal_ml_service_token_12345'),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  PLATFORM_ADMIN_EMAILS: z
    .string()
    .default('admin@example.com')
    .transform((s) =>
      s
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),

  ML_SERVICE_URL: z.string().url().default('http://localhost:8000'),
  ML_MODE: z.enum(['live', 'stub']).default('live'),

  PROVIDER_MODE: z.enum(['fixture', 'live']).default('fixture'),
  DEFAULT_LLM_PROVIDER: z.enum(['gemini', 'openrouter']).default('gemini'),
  DEFAULT_SEARCH_PROVIDER: z.enum(['searxng', 'tavily']).default('searxng'),
  ALLOW_BYOK_ONLY: boolFlag(false),

  // Google Gemini direct API (default benchmark answer provider)
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
  GEMINI_BENCHMARK_MODELS: z
    .string()
    .default('gemini-3.5-flash-lite,gemini-3.1-flash-lite')
    .transform((s) =>
      s
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean),
    ),
  GEMINI_GENERATION_MODEL: z.string().default('gemini-3.5-flash-lite'),
  GEMINI_THINKING_LEVEL: z.enum(['minimal', 'low', 'medium', 'high', 'default']).default('minimal'),
  DEFAULT_BENCHMARK_MAX_TOKENS: z.coerce.number().int().min(100).max(4000).default(1200),
  GEMINI_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(1).default(200),
  GEMINI_BENCHMARK_RESERVE: z.coerce.number().int().min(1).default(160),
  GEMINI_GENERATION_RESERVE: z.coerce.number().int().min(0).default(40),
  GEMINI_RPM_LIMIT: z.coerce.number().int().min(1).default(15),
  GEMINI_GROUNDING_DAILY_LIMIT: z.coerce.number().int().min(0).default(50),
  GEMINI_GROUNDING_ENABLED: boolFlag(false),

  // Self-hosted SearXNG (default zero-cost independent web-search provider)
  SEARXNG_BASE_URL: z.string().url().default('http://localhost:8888'),
  SEARXNG_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(1).default(250),
  SEARXNG_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).default(86400),
  SEARXNG_MIN_DELAY_MS: z.coerce.number().int().min(0).max(15000).default(1500),
  SEARXNG_TIMEOUT_MS: z.coerce.number().int().min(2000).max(60000).default(20000),
  SEARXNG_LANGUAGE: z.string().trim().min(2).max(16).default('en-IN'),

  // OpenRouter (legacy / optional secondary provider; preserved for historical observations)
  OPENROUTER_API_KEY: z.string().default(''),
  OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  OPENROUTER_BENCHMARK_MODELS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean),
    ),
  OPENROUTER_GENERATION_MODEL: z.string().default(''),
  OPENROUTER_APP_URL: z.string().default('http://localhost:8080'),
  OPENROUTER_APP_TITLE: z.string().default('GEOlytics'),
  OPENROUTER_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(1).default(45),
  OPENROUTER_BENCHMARK_RESERVE: z.coerce.number().int().min(1).default(35),
  OPENROUTER_GENERATION_RESERVE: z.coerce.number().int().min(0).default(10),
  OPENROUTER_RPM_LIMIT: z.coerce.number().int().min(1).default(15),

  // Tavily (legacy/optional search provider; preserved for historical data, not default)
  TAVILY_API_KEY: z.string().default(''),
  TAVILY_BASE_URL: z.string().url().default('https://api.tavily.com'),
  TAVILY_MONTHLY_CREDIT_LIMIT: z.coerce.number().int().min(1).default(950),
  TAVILY_DAILY_CREDIT_LIMIT: z.coerce.number().int().min(1).default(40),
  TAVILY_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).default(86400),

  // Website crawler & JS renderer
  CRAWLER_USER_AGENT: z.string().default('GEOlyticsBot/1.0 (+http://localhost:8080/methodology)'),
  CRAWLER_MAX_PAGES_DEFAULT: z.coerce.number().int().min(1).max(25).default(25),
  CRAWLER_COMPETITOR_MAX_PAGES: z.coerce.number().int().min(1).max(15).default(10),
  CRAWLER_COMPETITOR_DELAY_MS: z.coerce.number().int().min(200).max(10000).default(1500),
  CRAWLER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
  CRAWLER_MAX_BYTES: z.coerce.number().int().min(65536).max(5242880).default(2097152),
  AUDIT_JS_RENDER_ENABLED: boolFlag(false),
  RENDERER_SERVICE_URL: z.string().default(''),

  // Statistical methodology thresholds
  STATS_MIN_PROMPTS: z.coerce.number().int().min(1).max(500).default(20),
  STATS_MIN_REPS: z.coerce.number().int().min(1).max(20).default(2),
  STATS_MIN_EFFECT_SIZE: z.coerce.number().min(0).max(1).default(0.05),
  STATS_BOOTSTRAP_RESAMPLES: z.coerce.number().int().min(200).max(10000).default(2000),

  // ML baseline model identifier
  HF_BASELINE_SENTIMENT_MODEL: z
    .string()
    .default('lxyuan/distilbert-base-multilingual-cased-sentiments-student'),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  const data = parsed.data;

  // Enforce strong non-default secrets in production (Audit Finding #14)
  if (data.NODE_ENV === 'production') {
    const missingOrWeak: string[] = [];
    if (!raw.SESSION_SECRET || isPlaceholderSecret(data.SESSION_SECRET) || data.SESSION_SECRET.length < 32) {
      missingOrWeak.push('SESSION_SECRET (must be explicitly set to a >= 32-char non-default secret)');
    }
    if (!raw.MASTER_ENCRYPTION_KEY || isPlaceholderSecret(data.MASTER_ENCRYPTION_KEY)) {
      missingOrWeak.push('MASTER_ENCRYPTION_KEY (must be explicitly set to a 64-hex non-default key)');
    }
    if (!raw.ML_SERVICE_TOKEN || isPlaceholderSecret(data.ML_SERVICE_TOKEN) || data.ML_SERVICE_TOKEN.length < 24) {
      missingOrWeak.push('ML_SERVICE_TOKEN (must be explicitly set to a >= 24-char non-default token)');
    }
    if (missingOrWeak.length > 0) {
      throw new Error(
        `Refusing to start in production with missing or insecure default secrets: ${missingOrWeak.join('; ')}`,
      );
    }
  }

  if (data.GEMINI_BENCHMARK_MODELS.length === 0) {
    data.GEMINI_BENCHMARK_MODELS = [data.GEMINI_MODEL];
  }

  if (data.PROVIDER_MODE === 'live' && data.NODE_ENV !== 'test' && !data.ALLOW_BYOK_ONLY) {
    if (data.DEFAULT_LLM_PROVIDER === 'gemini' && !data.GEMINI_API_KEY) {
      throw new Error(
        'GEMINI_API_KEY is required when PROVIDER_MODE=live and DEFAULT_LLM_PROVIDER=gemini (or set ALLOW_BYOK_ONLY=true)',
      );
    }
    if (data.DEFAULT_LLM_PROVIDER === 'openrouter' && !data.OPENROUTER_API_KEY) {
      throw new Error(
        'OPENROUTER_API_KEY is required when PROVIDER_MODE=live and DEFAULT_LLM_PROVIDER=openrouter',
      );
    }
  }

  return data;
}

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = loadEnv();
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function getGeminiModels(env: AppEnv = getEnv()): string[] {
  return env.GEMINI_BENCHMARK_MODELS.length > 0 ? env.GEMINI_BENCHMARK_MODELS : [env.GEMINI_MODEL];
}

export function getGenerationModel(env: AppEnv = getEnv()): {
  provider: 'gemini' | 'openrouter';
  model: string;
} {
  if (env.DEFAULT_LLM_PROVIDER === 'gemini') {
    return {
      provider: 'gemini',
      model: env.GEMINI_GENERATION_MODEL.trim() || env.GEMINI_MODEL,
    };
  }
  const orModel =
    env.OPENROUTER_GENERATION_MODEL.trim() || env.OPENROUTER_BENCHMARK_MODELS[0];
  if (orModel) {
    return {
      provider: 'openrouter',
      model: orModel,
    };
  }
  return {
    provider: 'gemini',
    model: env.GEMINI_GENERATION_MODEL.trim() || env.GEMINI_MODEL,
  };
}
