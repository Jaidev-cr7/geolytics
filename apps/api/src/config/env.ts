import { z } from 'zod';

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

  // OpenRouter — strictly zero-cost by default; 1 free model is sufficient.
  OPENROUTER_API_KEY: z.string().default(''),
  OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  OPENROUTER_BENCHMARK_MODELS: z
    .string()
    .default('meta-llama/llama-3.3-70b-instruct:free')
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

  // Tavily — Free Researcher plan defaults (1,000 credits/month)
  TAVILY_API_KEY: z.string().default(''),
  TAVILY_BASE_URL: z.string().url().default('https://api.tavily.com'),
  TAVILY_MONTHLY_CREDIT_LIMIT: z.coerce.number().int().min(1).default(950),
  TAVILY_DAILY_CREDIT_LIMIT: z.coerce.number().int().min(1).default(40),
  TAVILY_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).default(86400),

  // Website crawler
  CRAWLER_USER_AGENT: z.string().default('GEOlyticsBot/1.0 (+http://localhost:8080/methodology)'),
  CRAWLER_MAX_PAGES_DEFAULT: z.coerce.number().int().min(1).max(25).default(25),
  CRAWLER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
  CRAWLER_MAX_BYTES: z.coerce.number().int().min(65536).max(5242880).default(2097152),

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
  if (data.OPENROUTER_BENCHMARK_MODELS.length === 0) {
    throw new Error('OPENROUTER_BENCHMARK_MODELS must specify at least 1 model identifier');
  }
  if (data.PROVIDER_MODE === 'live' && data.NODE_ENV !== 'test') {
    if (!data.OPENROUTER_API_KEY) {
      throw new Error('OPENROUTER_API_KEY is required when PROVIDER_MODE=live');
    }
    if (!data.TAVILY_API_KEY) {
      throw new Error('TAVILY_API_KEY is required when PROVIDER_MODE=live');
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

export function getGenerationModel(env: AppEnv = getEnv()): string {
  return env.OPENROUTER_GENERATION_MODEL.trim() || env.OPENROUTER_BENCHMARK_MODELS[0]!;
}
