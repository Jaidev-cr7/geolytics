import { getEnv } from '../../config/env.js';
import { getRedis } from '../../lib/redis.js';
import { FixtureLlmProvider, FixtureSearchProvider } from './fixtures.js';
import { OpenRouterProvider } from './openrouter.js';
import { TavilyProvider } from './tavily.js';
import type { LlmProvider, SearchProvider } from './types.js';

export type OpenRouterOperation = 'benchmark' | 'generation';

function utcDateKey(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function utcMonthKey(d = new Date()): string {
  return d.toISOString().slice(0, 7);
}

/**
 * Zero-cost budget manager backed by Redis (with in-memory fallback for unit tests).
 */
export class BudgetManager {
  private readonly memoryCounters = new Map<string, number>();

  private async getCount(key: string): Promise<number> {
    if (getEnv().NODE_ENV === 'test') {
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
    if (getEnv().NODE_ENV === 'test') {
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

  async getStatus(): Promise<{
    openrouter: {
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
      benchmarkReserve: number;
      benchmarkUsedToday: number;
      generationReserve: number;
      generationUsedToday: number;
    };
    tavily: {
      monthlyLimit: number;
      usedThisMonth: number;
      remainingThisMonth: number;
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
    };
  }> {
    const env = getEnv();
    const today = utcDateKey();
    const month = utcMonthKey();

    const [orGlobal, orBench, orGen, tvMonth, tvDay] = await Promise.all([
      this.getCount(`budget:openrouter:global:${today}`),
      this.getCount(`budget:openrouter:benchmark:${today}`),
      this.getCount(`budget:openrouter:generation:${today}`),
      this.getCount(`budget:tavily:month:${month}`),
      this.getCount(`budget:tavily:day:${today}`),
    ]);

    return {
      openrouter: {
        dailyLimit: env.OPENROUTER_DAILY_REQUEST_LIMIT,
        usedToday: orGlobal,
        remainingToday: Math.max(0, env.OPENROUTER_DAILY_REQUEST_LIMIT - orGlobal),
        benchmarkReserve: env.OPENROUTER_BENCHMARK_RESERVE,
        benchmarkUsedToday: orBench,
        generationReserve: env.OPENROUTER_GENERATION_RESERVE,
        generationUsedToday: orGen,
      },
      tavily: {
        monthlyLimit: env.TAVILY_MONTHLY_CREDIT_LIMIT,
        usedThisMonth: tvMonth,
        remainingThisMonth: Math.max(0, env.TAVILY_MONTHLY_CREDIT_LIMIT - tvMonth),
        dailyLimit: env.TAVILY_DAILY_CREDIT_LIMIT,
        usedToday: tvDay,
        remainingToday: Math.max(0, env.TAVILY_DAILY_CREDIT_LIMIT - tvDay),
      },
    };
  }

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
      this.incrBy(`budget:openrouter:global:${today}`, units, 48 * 3600),
      this.incrBy(`budget:openrouter:${operation}:${today}`, units, 48 * 3600),
    ]);
  }

  async canSpendTavily(credits: number): Promise<boolean> {
    const env = getEnv();
    if (env.PROVIDER_MODE === 'fixture') return true;
    const status = await this.getStatus();
    return (
      status.tavily.remainingThisMonth >= credits &&
      status.tavily.remainingToday >= credits
    );
  }

  async recordTavilyUsage(credits = 1): Promise<void> {
    if (getEnv().PROVIDER_MODE === 'fixture' || credits <= 0) return;
    const today = utcDateKey();
    const month = utcMonthKey();
    await Promise.all([
      this.incrBy(`budget:tavily:day:${today}`, credits, 48 * 3600),
      this.incrBy(`budget:tavily:month:${month}`, credits, 35 * 86400),
    ]);
  }
}

export const budgetManager = new BudgetManager();

/**
 * Simple circuit breaker per provider/model (opens after 5 consecutive failures for 5 minutes).
 */
export class CircuitBreaker {
  private readonly failures = new Map<string, { count: number; openUntil: number }>();

  isOpen(key: string): boolean {
    const entry = this.failures.get(key);
    if (!entry) return false;
    if (Date.now() >= entry.openUntil) {
      this.failures.delete(key);
      return false;
    }
    return entry.count >= 5;
  }

  recordSuccess(key: string): void {
    this.failures.delete(key);
  }

  recordFailure(key: string): void {
    const current = this.failures.get(key) ?? { count: 0, openUntil: 0 };
    const nextCount = current.count + 1;
    this.failures.set(key, {
      count: nextCount,
      openUntil: nextCount >= 5 ? Date.now() + 5 * 60 * 1000 : 0,
    });
  }
}

export const circuitBreaker = new CircuitBreaker();

export function getLlmProvider(): LlmProvider {
  return getEnv().PROVIDER_MODE === 'live' ? new OpenRouterProvider() : new FixtureLlmProvider();
}

export function getSearchProvider(): SearchProvider {
  return getEnv().PROVIDER_MODE === 'live' ? new TavilyProvider() : new FixtureSearchProvider();
}
