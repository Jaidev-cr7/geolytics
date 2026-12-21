import crypto from 'node:crypto';
import type { ByokProvider } from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';
import { getRedis } from '../../lib/redis.js';
import { FixtureLlmProvider, FixtureSearchProvider } from './fixtures.js';
import { GeminiProvider } from './gemini.js';
import { OpenRouterProvider } from './openrouter.js';
import { SearxngProvider } from './searxng.js';
import { TavilyProvider } from './tavily.js';
import type { LlmProvider, SearchProvider } from './types.js';

export type OpenRouterOperation = 'benchmark' | 'generation';
export type BudgetOperation = 'benchmark' | 'generation' | 'search' | 'grounding';
export type CredentialSource = 'platform' | 'byok' | 'none';
export type BudgetProvider = ByokProvider | 'SEARXNG';

export interface BudgetLimitSnapshot {
  key: string;
  used: number;
  limit: number;
  remaining: number;
}

export interface ReserveBudgetParams {
  orgId: string;
  provider: BudgetProvider | 'gemini' | 'openrouter' | 'tavily' | 'searxng';
  operation: BudgetOperation;
  units?: number;
  credentialSource?: CredentialSource;
  /** Optional explicit overrides (primarily for deterministic unit testing). */
  orgOverrides?: Array<{ operation: string; period: string; limitUnits: number }>;
  /** Force budget enforcement even when PROVIDER_MODE=fixture (for tests). */
  forceEnforce?: boolean;
}

export interface BudgetReservationResult {
  reserved: boolean;
  reservationId: string | null;
  reason?: string;
  limits: Record<string, BudgetLimitSnapshot>;
}

interface CounterSpec {
  label: string;
  key: string;
  limit: number;
  ttlSeconds: number;
}

interface StoredReservation {
  keys: string[];
  units: number;
  createdAt: number;
}

function utcDateKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function utcMonthKey(d = new Date()): string {
  return d.toISOString().slice(0, 7);
}

export function normalizeProviderName(
  provider: BudgetProvider | 'gemini' | 'openrouter' | 'tavily' | 'searxng' | string,
): BudgetProvider {
  const upper = provider.trim().toUpperCase();
  if (upper === 'GEMINI' || upper === 'GOOGLE') return 'GEMINI';
  if (upper === 'OPENROUTER') return 'OPENROUTER';
  if (upper === 'TAVILY') return 'TAVILY';
  if (upper === 'SEARXNG') return 'SEARXNG';
  return 'GEMINI';
}

/**
 * Atomic Lua script: verifies ALL counter keys stay within their limits before incrementing any.
 * KEYS = [...counterKeys, reservationKey]
 * ARGV = [units, reservationTtl, reservationJson, limit1, ttl1, limit2, ttl2, ...]
 * Returns:
 *   [1, newVal1, newVal2, ...] on success
 *   [0, failedIndex (1-based), currentVal, limit] on rejection
 */
const LUA_RESERVE_BUDGET = `
local numCounters = #KEYS - 1
local resKey = KEYS[#KEYS]
local units = tonumber(ARGV[1])
local resTtl = tonumber(ARGV[2])
local resJson = ARGV[3]

for i = 1, numCounters do
  local cur = tonumber(redis.call('GET', KEYS[i]) or '0')
  local lim = tonumber(ARGV[3 + (i - 1) * 2 + 1])
  if (cur + units) > lim then
    return {0, i, cur, lim}
  end
end

local out = {1}
for i = 1, numCounters do
  local ttl = tonumber(ARGV[3 + (i - 1) * 2 + 2])
  local nextVal = redis.call('INCRBY', KEYS[i], units)
  redis.call('EXPIRE', KEYS[i], ttl)
  table.insert(out, nextVal)
end

redis.call('SET', resKey, resJson, 'EX', resTtl)
return out
`;

/**
 * Atomic Lua script: refunds a pending reservation exactly once (idempotent).
 * KEYS = [reservationKey]
 * Returns 1 if refunded, 0 if already committed/expired/refunded.
 */
const LUA_REFUND_BUDGET = `
local resKey = KEYS[1]
local raw = redis.call('GET', resKey)
if not raw then
  return 0
end
redis.call('DEL', resKey)
local data = cjson.decode(raw)
local units = tonumber(data.units or 0)
if units > 0 and data.keys then
  for _, k in ipairs(data.keys) do
    local cur = tonumber(redis.call('GET', k) or '0')
    local nextVal = cur - units
    if nextVal <= 0 then
      redis.call('SET', k, 0, 'KEEPTTL')
    else
      redis.call('DECRBY', k, units)
    end
  end
end
return 1
`;

const RESERVATION_TTL_SECONDS = 3600;
const DAY_TTL_SECONDS = 48 * 3600;
const MONTH_TTL_SECONDS = 35 * 86400;

/**
 * Organization-aware + platform budget manager with atomic Redis Lua reservations
 * and an identical atomic in-memory fallback for `NODE_ENV=test` or Redis outages.
 */
export class BudgetManager {
  private readonly memoryCounters = new Map<string, number>();
  private readonly memoryReservations = new Map<string, StoredReservation>();

  private useMemoryOnly(): boolean {
    return getEnv().NODE_ENV === 'test';
  }

  resetMemoryState(): void {
    this.memoryCounters.clear();
    this.memoryReservations.clear();
  }

  private async getCount(key: string): Promise<number> {
    if (this.useMemoryOnly()) {
      return this.memoryCounters.get(key) ?? 0;
    }
    try {
      const val = await getRedis().get(key);
      return val ? Number.parseInt(val, 10) || 0 : 0;
    } catch {
      return this.memoryCounters.get(key) ?? 0;
    }
  }

  private async incrBy(key: string, amount: number, ttlSeconds: number): Promise<number> {
    if (this.useMemoryOnly()) {
      const next = (this.memoryCounters.get(key) ?? 0) + amount;
      this.memoryCounters.set(key, next);
      return next;
    }
    try {
      const redis = getRedis();
      const next = await redis.incrby(key, amount);
      await redis.expire(key, ttlSeconds);
      return next;
    } catch {
      const next = (this.memoryCounters.get(key) ?? 0) + amount;
      this.memoryCounters.set(key, next);
      return next;
    }
  }

  private async loadOrgOverrides(
    orgId: string,
    provider: BudgetProvider,
    operation: BudgetOperation,
  ): Promise<Array<{ operation: string; period: string; limitUnits: number }>> {
    try {
      return await prisma.providerBudget.findMany({
        where: {
          organizationId: orgId,
          provider,
          operation,
        },
        select: {
          operation: true,
          period: true,
          limitUnits: true,
        },
      });
    } catch (err) {
      if (getEnv().NODE_ENV === 'test') {
        return [];
      }
      logger.warn({ err, orgId, provider, operation }, 'Failed to load ProviderBudget overrides');
      return [];
    }
  }

  private buildCounterSpecs(params: {
    orgId: string;
    provider: BudgetProvider;
    operation: BudgetOperation;
    credentialSource: CredentialSource;
    orgOverrides: Array<{ operation: string; period: string; limitUnits: number }>;
  }): CounterSpec[] {
    const env = getEnv();
    const today = utcDateKey();
    const month = utcMonthKey();
    const provLower = params.provider.toLowerCase();
    const specs: CounterSpec[] = [];

    // 1. Platform shared quotas apply ONLY to platform credentials (BYOK bypasses platform quota!)
    if (params.credentialSource !== 'byok') {
      if (params.provider === 'GEMINI') {
        if (params.operation === 'grounding') {
          specs.push({
            label: 'platform_gemini_grounding_day',
            key: `budget:gemini:grounding:${today}`,
            limit: env.GEMINI_GROUNDING_DAILY_LIMIT,
            ttlSeconds: DAY_TTL_SECONDS,
          });
        } else {
          specs.push({
            label: 'platform_gemini_global_day',
            key: `budget:gemini:global:${today}`,
            limit: env.GEMINI_DAILY_REQUEST_LIMIT,
            ttlSeconds: DAY_TTL_SECONDS,
          });
          if (params.operation === 'benchmark') {
            specs.push({
              label: 'platform_gemini_benchmark_day',
              key: `budget:gemini:benchmark:${today}`,
              limit: env.GEMINI_BENCHMARK_RESERVE,
              ttlSeconds: DAY_TTL_SECONDS,
            });
          } else if (params.operation === 'generation') {
            specs.push({
              label: 'platform_gemini_generation_day',
              key: `budget:gemini:generation:${today}`,
              limit: env.GEMINI_GENERATION_RESERVE,
              ttlSeconds: DAY_TTL_SECONDS,
            });
          }
        }
      } else if (params.provider === 'OPENROUTER') {
        specs.push({
          label: 'platform_openrouter_global_day',
          key: `budget:openrouter:global:${today}`,
          limit: env.OPENROUTER_DAILY_REQUEST_LIMIT,
          ttlSeconds: DAY_TTL_SECONDS,
        });
        if (params.operation === 'benchmark') {
          specs.push({
            label: 'platform_openrouter_benchmark_day',
            key: `budget:openrouter:benchmark:${today}`,
            limit: env.OPENROUTER_BENCHMARK_RESERVE,
            ttlSeconds: DAY_TTL_SECONDS,
          });
        } else if (params.operation === 'generation') {
          specs.push({
            label: 'platform_openrouter_generation_day',
            key: `budget:openrouter:generation:${today}`,
            limit: env.OPENROUTER_GENERATION_RESERVE,
            ttlSeconds: DAY_TTL_SECONDS,
          });
        }
      } else if (params.provider === 'SEARXNG') {
        specs.push({
          label: 'platform_searxng_day',
          key: `budget:searxng:day:${today}`,
          limit: env.SEARXNG_DAILY_REQUEST_LIMIT,
          ttlSeconds: DAY_TTL_SECONDS,
        });
      } else if (params.provider === 'TAVILY') {
        specs.push({
          label: 'platform_tavily_day',
          key: `budget:tavily:day:${today}`,
          limit: env.TAVILY_DAILY_CREDIT_LIMIT,
          ttlSeconds: DAY_TTL_SECONDS,
        });
        specs.push({
          label: 'platform_tavily_month',
          key: `budget:tavily:month:${month}`,
          limit: env.TAVILY_MONTHLY_CREDIT_LIMIT,
          ttlSeconds: MONTH_TTL_SECONDS,
        });
      }
    }

    // 2. Org-specific ProviderBudget overrides ALWAYS apply (for both platform AND BYOK credentials!)
    for (const ov of params.orgOverrides) {
      if (ov.operation !== params.operation) continue;
      const periodUpper = ov.period.toUpperCase();
      if (periodUpper === 'DAY') {
        specs.push({
          label: `org_${provLower}_${params.operation}_day`,
          key: `budget:org:${params.orgId}:${provLower}:${params.operation}:day:${today}`,
          limit: ov.limitUnits,
          ttlSeconds: DAY_TTL_SECONDS,
        });
      } else if (periodUpper === 'MONTH') {
        specs.push({
          label: `org_${provLower}_${params.operation}_month`,
          key: `budget:org:${params.orgId}:${provLower}:${params.operation}:month:${month}`,
          limit: ov.limitUnits,
          ttlSeconds: MONTH_TTL_SECONDS,
        });
      }
    }

    return specs;
  }

  private reserveInMemory(
    specs: CounterSpec[],
    units: number,
    reservationId: string,
  ): BudgetReservationResult {
    const limits: Record<string, BudgetLimitSnapshot> = {};

    for (const s of specs) {
      const cur = this.memoryCounters.get(s.key) ?? 0;
      limits[s.label] = {
        key: s.key,
        used: cur,
        limit: s.limit,
        remaining: Math.max(0, s.limit - cur),
      };
      if (cur + units > s.limit) {
        return {
          reserved: false,
          reservationId: null,
          reason: `Budget limit exceeded for ${s.label} (${cur}/${s.limit}, requested ${units})`,
          limits,
        };
      }
    }

    for (const s of specs) {
      const next = (this.memoryCounters.get(s.key) ?? 0) + units;
      this.memoryCounters.set(s.key, next);
      limits[s.label] = {
        key: s.key,
        used: next,
        limit: s.limit,
        remaining: Math.max(0, s.limit - next),
      };
    }

    this.memoryReservations.set(reservationId, {
      keys: specs.map((s) => s.key),
      units,
      createdAt: Date.now(),
    });

    return { reserved: true, reservationId, limits };
  }

  /**
   * Atomically reserves budget units across all applicable platform and org-override counters.
   */
  async reserveBudget(params: ReserveBudgetParams): Promise<BudgetReservationResult> {
    const env = getEnv();
    const units = params.units ?? 1;
    const provider = normalizeProviderName(params.provider);
    const credentialSource: CredentialSource = params.credentialSource ?? 'platform';

    if (units <= 0 || (env.PROVIDER_MODE === 'fixture' && !params.forceEnforce)) {
      return { reserved: true, reservationId: null, limits: {} };
    }

    const orgOverrides =
      params.orgOverrides ?? (await this.loadOrgOverrides(params.orgId, provider, params.operation));

    const specs = this.buildCounterSpecs({
      orgId: params.orgId,
      provider,
      operation: params.operation,
      credentialSource,
      orgOverrides,
    });

    // E.g. BYOK credential with no org-specific overrides configured -> allowed immediately
    if (specs.length === 0) {
      return { reserved: true, reservationId: null, limits: {} };
    }

    const reservationId = crypto.randomUUID();

    if (this.useMemoryOnly()) {
      return this.reserveInMemory(specs, units, reservationId);
    }

    const resKey = `budget:res:${reservationId}`;
    const keys = [...specs.map((s) => s.key), resKey];
    const resPayload = JSON.stringify({
      keys: specs.map((s) => s.key),
      units,
      orgId: params.orgId,
      provider,
      operation: params.operation,
      credentialSource,
    });
    const argv: Array<string | number> = [units, RESERVATION_TTL_SECONDS, resPayload];
    for (const s of specs) {
      argv.push(s.limit, s.ttlSeconds);
    }

    try {
      const redis = getRedis();
      const raw = (await redis.eval(LUA_RESERVE_BUDGET, keys.length, ...keys, ...argv)) as number[];
      const ok = Number(raw?.[0]) === 1;
      if (!ok) {
        const failedIdx = Math.max(0, Number(raw?.[1] ?? 1) - 1);
        const curVal = Number(raw?.[2] ?? 0);
        const limVal = Number(raw?.[3] ?? 0);
        const failedSpec = specs[failedIdx];
        const limits: Record<string, BudgetLimitSnapshot> = {};
        if (failedSpec) {
          limits[failedSpec.label] = {
            key: failedSpec.key,
            used: curVal,
            limit: limVal,
            remaining: Math.max(0, limVal - curVal),
          };
        }
        return {
          reserved: false,
          reservationId: null,
          reason: `Budget limit exceeded for ${failedSpec?.label ?? provider} (${curVal}/${limVal}, requested ${units})`,
          limits,
        };
      }

      const limits: Record<string, BudgetLimitSnapshot> = {};
      specs.forEach((s, i) => {
        const nextVal = Number(raw[i + 1] ?? 0);
        limits[s.label] = {
          key: s.key,
          used: nextVal,
          limit: s.limit,
          remaining: Math.max(0, s.limit - nextVal),
        };
      });

      return { reserved: true, reservationId, limits };
    } catch (err) {
      logger.warn({ err }, 'Redis atomic reserveBudget failed; falling back to in-memory budget');
      return this.reserveInMemory(specs, units, reservationId);
    }
  }

  /**
   * Finalizes a reservation once an upstream provider call has been executed (success or failure).
   * Prevents the reservation from later being refunded.
   */
  async commitReservation(reservationId: string | null | undefined): Promise<void> {
    if (!reservationId) return;
    if (this.memoryReservations.has(reservationId)) {
      this.memoryReservations.delete(reservationId);
    }
    if (this.useMemoryOnly()) return;
    try {
      await getRedis().del(`budget:res:${reservationId}`);
    } catch {
      // Best-effort cleanup; TTL expires reservation key automatically
    }
  }

  /**
   * Atomically refunds a reservation ONLY when the upstream provider was NOT called
   * (e.g., cache hit, validation failure, or missing API key).
   */
  async refundReservation(reservationId: string | null | undefined): Promise<boolean> {
    if (!reservationId) return false;

    const memRes = this.memoryReservations.get(reservationId);
    if (memRes) {
      this.memoryReservations.delete(reservationId);
      for (const k of memRes.keys) {
        const cur = this.memoryCounters.get(k) ?? 0;
        this.memoryCounters.set(k, Math.max(0, cur - memRes.units));
      }
      return true;
    }

    if (this.useMemoryOnly()) return false;

    try {
      const refunded = await getRedis().eval(LUA_REFUND_BUDGET, 1, `budget:res:${reservationId}`);
      return Number(refunded) === 1;
    } catch (err) {
      logger.warn({ err, reservationId }, 'Failed to refund Redis budget reservation');
      return false;
    }
  }

  /**
   * Non-mutating pre-flight check (used by `/runs/estimate` and batch creation guardrails).
   */
  async canSpendProvider(params: {
    orgId: string;
    provider: BudgetProvider | 'gemini' | 'openrouter' | 'tavily' | 'searxng';
    operation: BudgetOperation;
    units: number;
    credentialSource?: CredentialSource;
  }): Promise<boolean> {
    const env = getEnv();
    if (params.units <= 0 || env.PROVIDER_MODE === 'fixture') return true;
    const provider = normalizeProviderName(params.provider);
    const credentialSource: CredentialSource = params.credentialSource ?? 'platform';
    const orgOverrides = await this.loadOrgOverrides(params.orgId, provider, params.operation);
    const specs = this.buildCounterSpecs({
      orgId: params.orgId,
      provider,
      operation: params.operation,
      credentialSource,
      orgOverrides,
    });
    if (specs.length === 0) return true;

    const counts = await Promise.all(specs.map((s) => this.getCount(s.key)));
    for (let i = 0; i < specs.length; i += 1) {
      if ((counts[i] ?? 0) + params.units > specs[i]!.limit) {
        return false;
      }
    }
    return true;
  }

  async getStatus(orgId?: string): Promise<{
    gemini: {
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
      benchmarkReserve: number;
      benchmarkUsedToday: number;
      generationReserve: number;
      generationUsedToday: number;
      groundingDailyLimit: number;
      groundingUsedToday: number;
    };
    openrouter: {
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
      benchmarkReserve: number;
      benchmarkUsedToday: number;
      generationReserve: number;
      generationUsedToday: number;
    };
    searxng: {
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
    };
    tavily: {
      monthlyLimit: number;
      usedThisMonth: number;
      remainingThisMonth: number;
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
    };
    orgOverrides?: Array<{
      provider: string;
      operation: string;
      period: string;
      limitUnits: number;
      usedUnits: number;
      remainingUnits: number;
    }>;
  }> {
    const env = getEnv();
    const today = utcDateKey();
    const month = utcMonthKey();

    const [
      gemGlobal,
      gemBench,
      gemGen,
      gemGround,
      orGlobal,
      orBench,
      orGen,
      sxDay,
      tvMonth,
      tvDay,
    ] = await Promise.all([
      this.getCount(`budget:gemini:global:${today}`),
      this.getCount(`budget:gemini:benchmark:${today}`),
      this.getCount(`budget:gemini:generation:${today}`),
      this.getCount(`budget:gemini:grounding:${today}`),
      this.getCount(`budget:openrouter:global:${today}`),
      this.getCount(`budget:openrouter:benchmark:${today}`),
      this.getCount(`budget:openrouter:generation:${today}`),
      this.getCount(`budget:searxng:day:${today}`),
      this.getCount(`budget:tavily:month:${month}`),
      this.getCount(`budget:tavily:day:${today}`),
    ]);

    let orgOverrides:
      | Array<{
          provider: string;
          operation: string;
          period: string;
          limitUnits: number;
          usedUnits: number;
          remainingUnits: number;
        }>
      | undefined;

    if (orgId) {
      try {
        const rows = await prisma.providerBudget.findMany({
          where: { organizationId: orgId },
          orderBy: [{ provider: 'asc' }, { operation: 'asc' }],
        });
        orgOverrides = await Promise.all(
          rows.map(async (r) => {
            const periodKey = r.period.toUpperCase() === 'MONTH' ? `month:${month}` : `day:${today}`;
            const counterKey = `budget:org:${orgId}:${r.provider.toLowerCase()}:${r.operation}:${periodKey}`;
            const usedUnits = await this.getCount(counterKey);
            return {
              provider: r.provider,
              operation: r.operation,
              period: r.period,
              limitUnits: r.limitUnits,
              usedUnits,
              remainingUnits: Math.max(0, r.limitUnits - usedUnits),
            };
          }),
        );
      } catch {
        orgOverrides = [];
      }
    }

    return {
      gemini: {
        dailyLimit: env.GEMINI_DAILY_REQUEST_LIMIT,
        usedToday: gemGlobal,
        remainingToday: Math.max(0, env.GEMINI_DAILY_REQUEST_LIMIT - gemGlobal),
        benchmarkReserve: env.GEMINI_BENCHMARK_RESERVE,
        benchmarkUsedToday: gemBench,
        generationReserve: env.GEMINI_GENERATION_RESERVE,
        generationUsedToday: gemGen,
        groundingDailyLimit: env.GEMINI_GROUNDING_DAILY_LIMIT,
        groundingUsedToday: gemGround,
      },
      openrouter: {
        dailyLimit: env.OPENROUTER_DAILY_REQUEST_LIMIT,
        usedToday: orGlobal,
        remainingToday: Math.max(0, env.OPENROUTER_DAILY_REQUEST_LIMIT - orGlobal),
        benchmarkReserve: env.OPENROUTER_BENCHMARK_RESERVE,
        benchmarkUsedToday: orBench,
        generationReserve: env.OPENROUTER_GENERATION_RESERVE,
        generationUsedToday: orGen,
      },
      searxng: {
        dailyLimit: env.SEARXNG_DAILY_REQUEST_LIMIT,
        usedToday: sxDay,
        remainingToday: Math.max(0, env.SEARXNG_DAILY_REQUEST_LIMIT - sxDay),
      },
      tavily: {
        monthlyLimit: env.TAVILY_MONTHLY_CREDIT_LIMIT,
        usedThisMonth: tvMonth,
        remainingThisMonth: Math.max(0, env.TAVILY_MONTHLY_CREDIT_LIMIT - tvMonth),
        dailyLimit: env.TAVILY_DAILY_CREDIT_LIMIT,
        usedToday: tvDay,
        remainingToday: Math.max(0, env.TAVILY_DAILY_CREDIT_LIMIT - tvDay),
      },
      ...(orgOverrides !== undefined ? { orgOverrides } : {}),
    };
  }

  // Legacy convenience helpers preserved for backward compatibility
  async canSpendOpenRouter(operation: OpenRouterOperation, units: number): Promise<boolean> {
    const env = getEnv();
    if (env.PROVIDER_MODE === 'fixture') return true;
    const status = await this.getStatus();
    if (status.openrouter.remainingToday < units) return false;
    if (operation === 'benchmark') {
      return status.openrouter.benchmarkUsedToday + units <= status.openrouter.benchmarkReserve;
    }
    return status.openrouter.generationUsedToday + units <= status.openrouter.generationReserve;
  }

  async recordOpenRouterUsage(operation: OpenRouterOperation, units = 1): Promise<void> {
    if (getEnv().PROVIDER_MODE === 'fixture') return;
    const today = utcDateKey();
    await Promise.all([
      this.incrBy(`budget:openrouter:global:${today}`, units, DAY_TTL_SECONDS),
      this.incrBy(`budget:openrouter:${operation}:${today}`, units, DAY_TTL_SECONDS),
    ]);
  }

  async canSpendTavily(credits: number): Promise<boolean> {
    const env = getEnv();
    if (env.PROVIDER_MODE === 'fixture') return true;
    const status = await this.getStatus();
    return (
      status.tavily.remainingThisMonth >= credits && status.tavily.remainingToday >= credits
    );
  }

  async recordTavilyUsage(credits = 1): Promise<void> {
    if (getEnv().PROVIDER_MODE === 'fixture' || credits <= 0) return;
    const today = utcDateKey();
    const month = utcMonthKey();
    await Promise.all([
      this.incrBy(`budget:tavily:day:${today}`, credits, DAY_TTL_SECONDS),
      this.incrBy(`budget:tavily:month:${month}`, credits, MONTH_TTL_SECONDS),
    ]);
  }
}

export const budgetManager = new BudgetManager();

export interface CircuitBreakerStatus {
  key: string;
  provider: string;
  model: string;
  state: 'OPEN' | 'CLOSED';
  failures: number;
  openUntil: number | null;
  lastErrorKind: string | null;
  lastFailureAt: number | null;
}

interface CircuitEntry {
  failures: number;
  openUntil: number;
  lastErrorKind: string | null;
  lastFailureAt: number | null;
}

const CB_INDEX_KEY = 'cb:tracked_keys';

/**
 * Distributed circuit breaker backed by Redis keys (`cb:<provider>:<model>`)
 * with an identical in-memory fallback in `NODE_ENV=test` or when Redis is unavailable.
 * Opens after `failureThreshold` (default 5) consecutive failures for `cooldownMs` (default 5 min).
 */
export class DistributedCircuitBreaker {
  private readonly memoryEntries = new Map<string, CircuitEntry>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(options?: { failureThreshold?: number; cooldownMs?: number }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.cooldownMs = options?.cooldownMs ?? 5 * 60 * 1000;
  }

  private useMemoryOnly(): boolean {
    return getEnv().NODE_ENV === 'test';
  }

  private formatKey(providerOrKey: string, model?: string): string {
    if (model !== undefined) {
      return `cb:${providerOrKey.toLowerCase()}:${model}`;
    }
    return providerOrKey.startsWith('cb:') ? providerOrKey : `cb:${providerOrKey}`;
  }

  private parseKey(fullKey: string): { provider: string; model: string } {
    const stripped = fullKey.startsWith('cb:') ? fullKey.slice(3) : fullKey;
    const idx = stripped.indexOf(':');
    if (idx === -1) return { provider: stripped, model: 'default' };
    return {
      provider: stripped.slice(0, idx),
      model: stripped.slice(idx + 1),
    };
  }

  private toStatus(fullKey: string, entry: CircuitEntry | null): CircuitBreakerStatus {
    const { provider, model } = this.parseKey(fullKey);
    const now = Date.now();
    const isOpen = Boolean(entry && entry.failures >= this.failureThreshold && now < entry.openUntil);
    return {
      key: fullKey,
      provider,
      model,
      state: isOpen ? 'OPEN' : 'CLOSED',
      failures: entry && (entry.openUntil === 0 || now < entry.openUntil) ? entry.failures : 0,
      openUntil: isOpen && entry ? entry.openUntil : null,
      lastErrorKind: entry?.lastErrorKind ?? null,
      lastFailureAt: entry?.lastFailureAt ?? null,
    };
  }

  private async readEntry(fullKey: string): Promise<CircuitEntry | null> {
    if (this.useMemoryOnly()) {
      return this.memoryEntries.get(fullKey) ?? null;
    }
    try {
      const raw = await getRedis().get(fullKey);
      if (!raw) return null;
      return JSON.parse(raw) as CircuitEntry;
    } catch {
      return this.memoryEntries.get(fullKey) ?? null;
    }
  }

  async isOpen(providerOrKey: string, model?: string): Promise<boolean> {
    const fullKey = this.formatKey(providerOrKey, model);
    const entry = await this.readEntry(fullKey);
    if (!entry) return false;
    if (entry.failures < this.failureThreshold) return false;
    if (Date.now() >= entry.openUntil) {
      // Cooldown expired — allow half-open probe
      await this.recordSuccess(providerOrKey, model);
      return false;
    }
    return true;
  }

  async recordSuccess(providerOrKey: string, model?: string): Promise<void> {
    const fullKey = this.formatKey(providerOrKey, model);
    this.memoryEntries.delete(fullKey);
    if (this.useMemoryOnly()) return;
    try {
      const redis = getRedis();
      await redis.del(fullKey);
      await redis.srem(CB_INDEX_KEY, fullKey);
    } catch {
      // Ignore Redis errors
    }
  }

  async recordFailure(
    providerOrKey: string,
    model?: string,
    errorKind?: string,
  ): Promise<{ opened: boolean; failureCount: number; openUntil: number | null }> {
    const fullKey = this.formatKey(providerOrKey, model);
    const now = Date.now();
    const current = await this.readEntry(fullKey);
    const baseFailures =
      current && (current.openUntil === 0 || now < current.openUntil) ? current.failures : 0;
    const nextFailures = baseFailures + 1;
    const opened = nextFailures >= this.failureThreshold;
    const openUntil = opened ? now + this.cooldownMs : 0;
    const nextEntry: CircuitEntry = {
      failures: nextFailures,
      openUntil,
      lastErrorKind: errorKind ?? current?.lastErrorKind ?? null,
      lastFailureAt: now,
    };

    if (this.useMemoryOnly()) {
      this.memoryEntries.set(fullKey, nextEntry);
      return { opened, failureCount: nextFailures, openUntil: opened ? openUntil : null };
    }

    const ttlSec = Math.max(60, Math.ceil((this.cooldownMs + 60_000) / 1000));
    try {
      const redis = getRedis();
      await redis.set(fullKey, JSON.stringify(nextEntry), 'EX', ttlSec);
      await redis.sadd(CB_INDEX_KEY, fullKey);
      await redis.expire(CB_INDEX_KEY, Math.max(ttlSec, 3600));
    } catch {
      this.memoryEntries.set(fullKey, nextEntry);
    }

    return { opened, failureCount: nextFailures, openUntil: opened ? openUntil : null };
  }

  async getStatus(): Promise<CircuitBreakerStatus[]>;
  async getStatus(providerOrKey: string, model?: string): Promise<CircuitBreakerStatus>;
  async getStatus(
    providerOrKey?: string,
    model?: string,
  ): Promise<CircuitBreakerStatus | CircuitBreakerStatus[]> {
    if (providerOrKey !== undefined) {
      const fullKey = this.formatKey(providerOrKey, model);
      const entry = await this.readEntry(fullKey);
      return this.toStatus(fullKey, entry);
    }

    if (this.useMemoryOnly()) {
      return Array.from(this.memoryEntries.entries()).map(([k, v]) => this.toStatus(k, v));
    }

    try {
      const redis = getRedis();
      const keys = await redis.smembers(CB_INDEX_KEY);
      if (keys.length === 0) return [];
      const statuses = await Promise.all(
        keys.map(async (k) => {
          const entry = await this.readEntry(k);
          return this.toStatus(k, entry);
        }),
      );
      return statuses.filter((s) => s.failures > 0 || s.state === 'OPEN');
    } catch {
      return Array.from(this.memoryEntries.entries()).map(([k, v]) => this.toStatus(k, v));
    }
  }

  async reset(): Promise<void> {
    this.memoryEntries.clear();
    if (this.useMemoryOnly()) return;
    try {
      const redis = getRedis();
      const keys = await redis.smembers(CB_INDEX_KEY);
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      await redis.del(CB_INDEX_KEY);
    } catch {
      // Ignore Redis errors
    }
  }
}

export const circuitBreaker = new DistributedCircuitBreaker();

export function getLlmProvider(providerKey?: string, mode?: 'live' | 'fixture'): LlmProvider {
  const env = getEnv();
  const effectiveMode = mode ?? env.PROVIDER_MODE;
  const effectiveProvider = (providerKey ?? env.DEFAULT_LLM_PROVIDER).trim().toLowerCase();

  if (effectiveMode === 'fixture') {
    return new FixtureLlmProvider(effectiveProvider === 'openrouter' ? 'openrouter' : 'gemini');
  }
  if (effectiveProvider === 'openrouter') {
    return new OpenRouterProvider();
  }
  return new GeminiProvider();
}

export function getSearchProvider(providerKey?: string, mode?: 'live' | 'fixture'): SearchProvider {
  const env = getEnv();
  const effectiveMode = mode ?? env.PROVIDER_MODE;
  const effectiveProvider = (providerKey ?? env.DEFAULT_SEARCH_PROVIDER).trim().toLowerCase();

  if (effectiveMode === 'fixture') {
    return new FixtureSearchProvider(effectiveProvider === 'tavily' ? 'tavily' : 'searxng');
  }
  if (effectiveProvider === 'tavily') {
    return new TavilyProvider();
  }
  return new SearxngProvider();
}
