import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret } from '../src/lib/crypto.js';
import { BudgetManager, DistributedCircuitBreaker } from '../src/modules/providers/budget.js';
import {
  classifyGeminiError,
  GeminiProvider,
  probeGeminiCapabilities,
  type GeminiClientFactory,
} from '../src/modules/providers/gemini.js';
import {
  buildSearxngCacheKey,
  classifySearxngError,
  SearxngProvider,
} from '../src/modules/providers/searxng.js';
import { computeRetryDelayMs } from '../src/modules/providers/types.js';

describe('GeminiProvider & Capability Probe', () => {
  it('generates with systemInstruction and extracts SEARCH_GROUNDING chunks cleanly', async () => {
    const generateContent = vi.fn().mockResolvedValue({
      responseId: 'resp-gem-1',
      modelVersion: 'gemma-4-26b-a4b-it-001',
      text: 'AcmeCloud is a strong project management tool.',
      candidates: [
        {
          finishReason: 'STOP',
          content: { parts: [{ text: 'AcmeCloud is a strong project management tool.' }] },
          groundingMetadata: {
            webSearchQueries: ['best project management tools'],
            groundingChunks: [
              { web: { uri: 'https://www.g2.com/categories/pm', title: 'G2 PM' } },
              { web: { uri: 'https://www.g2.com/categories/pm', title: 'G2 PM Duplicate' } },
              { web: { uri: 'https://acmecloud.example.com/features', title: 'AcmeCloud' } },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 25,
        candidatesTokenCount: 40,
        totalTokenCount: 65,
      },
    });

    const factory: GeminiClientFactory = () => ({ models: { generateContent } });
    const provider = new GeminiProvider(factory);

    const res = await provider.generate({
      model: 'gemma-4-26b-a4b-it',
      messages: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Best PM tools?' },
      ],
      temperature: 0.7,
      maxTokens: 256,
      seed: 42,
      useGrounding: true,
      apiKey: 'test-gemini-key-1234',
    });

    expect(res.provider).toBe('gemini');
    expect(res.requestedModel).toBe('gemma-4-26b-a4b-it');
    expect(res.servedModel).toBe('gemma-4-26b-a4b-it-001');
    expect(res.modelRouting).toBe('VARIANT');
    expect(res.usage).toEqual({ promptTokens: 25, completionTokens: 40, totalTokens: 65, costUsd: 0 });
    expect(res.providerCitations).toHaveLength(2);
    expect(res.providerCitations[0]).toEqual({
      url: 'https://www.g2.com/categories/pm',
      title: 'G2 PM',
      evidenceType: 'SEARCH_GROUNDING',
    });
    expect(res.effectiveParams?.systemPromptPlacement).toBe('system_instruction');
    expect(generateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemma-4-26b-a4b-it',
        config: expect.objectContaining({
          systemInstruction: 'Be concise.',
          tools: [{ googleSearch: {} }],
        }),
      }),
    );
  });

  it('falls back from systemInstruction to user_prefix when Gemma rejects developer instructions', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(new Error('INVALID_ARGUMENT: Developer instruction is not enabled for models/gemma-4-26b-a4b-it'))
      .mockResolvedValueOnce({
        responseId: 'resp-gemma-2',
        modelVersion: 'gemma-4-26b-a4b-it',
        text: 'HTTP 200 means OK.',
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'HTTP 200 means OK.' }] } }],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, totalTokenCount: 18 },
      });

    const provider = new GeminiProvider(() => ({ models: { generateContent } }));
    const res = await provider.generate({
      model: 'gemma-4-26b-a4b-it',
      messages: [
        { role: 'system', content: 'Answer concisely.' },
        { role: 'user', content: 'What is HTTP 200?' },
      ],
      temperature: 0,
      maxTokens: 64,
      apiKey: 'test-gemini-key-1234',
    });

    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(res.modelRouting).toBe('MATCH');
    expect(res.effectiveParams?.systemPromptPlacement).toBe('user_prefix');
    const secondCallArgs = generateContent.mock.calls[1]![0] as {
      contents: Array<{ parts: Array<{ text: string }> }>;
      config: Record<string, unknown>;
    };
    expect(secondCallArgs.config.systemInstruction).toBeUndefined();
    expect(secondCallArgs.contents[0]?.parts[0]?.text).toContain('Answer concisely.');
    expect(secondCallArgs.contents[0]?.parts[0]?.text).toContain('What is HTTP 200?');
  });

  it('accounts for Gemma 4 thoughtsTokenCount and totalTokenCount fallback in completionTokens', async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        responseId: 'resp-thoughts-1',
        modelVersion: 'gemma-4-26b-a4b-it',
        text: 'OK.',
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK.' }] } }],
        usageMetadata: {
          promptTokenCount: 18,
          candidatesTokenCount: 4,
          thoughtsTokenCount: 30,
          totalTokenCount: 52,
        },
      })
      .mockResolvedValueOnce({
        responseId: 'resp-fallback-2',
        modelVersion: 'gemma-4-26b-a4b-it',
        text: 'OK.',
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK.' }] } }],
        usageMetadata: {
          promptTokenCount: 18,
          candidatesTokenCount: 0,
          totalTokenCount: 40,
        },
      });

    const provider = new GeminiProvider(() => ({ models: { generateContent } }));
    const r1 = await provider.generate({
      model: 'gemma-4-26b-a4b-it',
      messages: [{ role: 'user', content: 'Hi' }],
      temperature: 0,
      maxTokens: 64,
      apiKey: 'test-gemini-key-1234',
    });
    expect(r1.usage.completionTokens).toBe(34);
    expect(r1.usage.totalTokens).toBe(52);

    const r2 = await provider.generate({
      model: 'gemma-4-26b-a4b-it',
      messages: [{ role: 'user', content: 'Hi' }],
      temperature: 0,
      maxTokens: 64,
      apiKey: 'test-gemini-key-1234',
    });
    expect(r2.usage.completionTokens).toBe(22);
    expect(r2.usage.totalTokens).toBe(40);
  });

  it('runs two-request probeGeminiCapabilities and reports unsupported grounding without fabricating evidence', async () => {
    const generateContent = vi
      .fn()
      // 1st probe request (direct generation): succeeds
      .mockResolvedValueOnce({
        responseId: 'probe-1',
        modelVersion: 'gemma-4-26b-a4b-it',
        text: 'HTTP 200 indicates a successful request.',
        candidates: [{ finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 8, totalTokenCount: 18 },
      })
      // 2nd probe request (Google Search grounding): unsupported on Gemma
      .mockRejectedValueOnce(Object.assign(new Error('INVALID_ARGUMENT: googleSearch tool is not supported'), { status: 400 }));

    const provider = new GeminiProvider(() => ({ models: { generateContent } }));
    const probe = await probeGeminiCapabilities({
      apiKey: 'test-gemini-key-1234',
      model: 'gemma-4-26b-a4b-it',
      provider,
    });

    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(probe.generation.supported).toBe(true);
    expect(probe.generation.servedModel).toBe('gemma-4-26b-a4b-it');
    expect(probe.googleSearchGrounding.supported).toBe(false);
    expect(probe.googleSearchGrounding.returnedCitations).toBe(0);
    expect(probe.googleSearchGrounding.errorKind).toBe('INVALID_REQUEST');
  });

  it('classifies Gemini API errors accurately (auth, rate limit with Retry-After, daily quota, unavailable)', () => {
    expect(classifyGeminiError(Object.assign(new Error('API key not valid'), { status: 401 })).kind).toBe('AUTH_FAILED');
    const rl = classifyGeminiError(Object.assign(new Error('RESOURCE_EXHAUSTED: retry in 12s'), { status: 429 }));
    expect(rl.kind).toBe('RATE_LIMITED');
    expect(rl.retryable).toBe(true);
    expect(rl.retryAfterMs).toBe(12_000);

    const quota = classifyGeminiError(Object.assign(new Error('Daily quota exceeded for day'), { status: 429 }));
    expect(quota.kind).toBe('QUOTA_EXHAUSTED');
    expect(quota.retryable).toBe(false);

    const unavail = classifyGeminiError(Object.assign(new Error('Model not found'), { status: 404 }));
    expect(unavail.kind).toBe('MODEL_UNAVAILABLE');
    expect(unavail.retryable).toBe(false);
  });
});

describe('Atomic Budget Reserve / Commit / Refund & Org Overrides', () => {
  let manager: BudgetManager;

  beforeEach(() => {
    manager = new BudgetManager();
    manager.resetMemoryState();
  });

  it('atomically reserves, rejects over-limit without partial increment, refunds idempotently, and blocks refund after commit', async () => {
    const r1 = await manager.reserveBudget({
      orgId: 'org-1',
      provider: 'GEMINI',
      operation: 'benchmark',
      units: 2,
      credentialSource: 'platform',
      orgOverrides: [{ operation: 'benchmark', period: 'DAY', limitUnits: 3 }],
      forceEnforce: true,
    });
    expect(r1.reserved).toBe(true);
    expect(r1.reservationId).toBeTruthy();

    // Requesting 2 more exceeds org override of 3 -> rejected atomically (platform counter must NOT increment!)
    const r2 = await manager.reserveBudget({
      orgId: 'org-1',
      provider: 'GEMINI',
      operation: 'benchmark',
      units: 2,
      credentialSource: 'platform',
      orgOverrides: [{ operation: 'benchmark', period: 'DAY', limitUnits: 3 }],
      forceEnforce: true,
    });
    expect(r2.reserved).toBe(false);
    expect(r2.reason).toMatch(/Budget limit exceeded/);

    // Refund r1 (simulating upstream never called) -> restores full 3 units
    expect(await manager.refundReservation(r1.reservationId)).toBe(true);
    // Idempotent second refund returns false
    expect(await manager.refundReservation(r1.reservationId)).toBe(false);

    // Now reserving 3 units succeeds!
    const r3 = await manager.reserveBudget({
      orgId: 'org-1',
      provider: 'GEMINI',
      operation: 'benchmark',
      units: 3,
      credentialSource: 'platform',
      orgOverrides: [{ operation: 'benchmark', period: 'DAY', limitUnits: 3 }],
      forceEnforce: true,
    });
    expect(r3.reserved).toBe(true);

    // Commit r3 (upstream WAS called, even if it failed!) -> subsequent refund MUST NOT restore budget
    await manager.commitReservation(r3.reservationId);
    expect(await manager.refundReservation(r3.reservationId)).toBe(false);
  });

  it('allows BYOK credentials to bypass platform quota while still enforcing org-specific overrides', async () => {
    const byokUnlimited = await manager.reserveBudget({
      orgId: 'org-2',
      provider: 'GEMINI',
      operation: 'benchmark',
      units: 9999,
      credentialSource: 'byok',
      orgOverrides: [],
      forceEnforce: true,
    });
    expect(byokUnlimited.reserved).toBe(true);

    const byokWithOrgCap = await manager.reserveBudget({
      orgId: 'org-2',
      provider: 'GEMINI',
      operation: 'benchmark',
      units: 5,
      credentialSource: 'byok',
      orgOverrides: [{ operation: 'benchmark', period: 'DAY', limitUnits: 2 }],
      forceEnforce: true,
    });
    expect(byokWithOrgCap.reserved).toBe(false);
  });
});

describe('Distributed Circuit Breaker & Retry-After Jitter Backoff', () => {
  it('opens after consecutive failures, reports status, and resets cleanly on success', async () => {
    const cb = new DistributedCircuitBreaker({ failureThreshold: 3, cooldownMs: 60_000 });
    await cb.reset();

    expect(await cb.isOpen('gemini', 'gemma-4-26b-a4b-it')).toBe(false);
    await cb.recordFailure('gemini', 'gemma-4-26b-a4b-it', 'RATE_LIMITED');
    await cb.recordFailure('gemini', 'gemma-4-26b-a4b-it', 'RATE_LIMITED');
    expect(await cb.isOpen('gemini', 'gemma-4-26b-a4b-it')).toBe(false);

    const third = await cb.recordFailure('gemini', 'gemma-4-26b-a4b-it', 'UPSTREAM_ERROR');
    expect(third.opened).toBe(true);
    expect(await cb.isOpen('gemini', 'gemma-4-26b-a4b-it')).toBe(true);

    const status = await cb.getStatus('gemini', 'gemma-4-26b-a4b-it');
    expect(status.state).toBe('OPEN');
    expect(status.failures).toBe(3);
    expect(status.lastErrorKind).toBe('UPSTREAM_ERROR');

    await cb.recordSuccess('gemini', 'gemma-4-26b-a4b-it');
    expect(await cb.isOpen('gemini', 'gemma-4-26b-a4b-it')).toBe(false);
  });

  it('computes bounded Retry-After delay with +/-20% jitter and exponential fallback', () => {
    // randomFn=0 -> 0.8x, randomFn=0.5 -> 1.0x, randomFn=1 -> 1.2x
    expect(computeRetryDelayMs(1, 10_000, () => 0)).toBe(8_000);
    expect(computeRetryDelayMs(1, 10_000, () => 0.5)).toBe(10_000);
    expect(computeRetryDelayMs(1, 10_000, () => 1)).toBe(12_000);

    // Clamped to MAX_MS = 120_000 and MIN_MS = 1_000
    expect(computeRetryDelayMs(1, 500_000, () => 1)).toBe(120_000);
    expect(computeRetryDelayMs(1, 100, () => 0)).toBe(1_000);

    // Exponential backoff without Retry-After: attempt 0 -> 2000ms, attempt 2 -> 8000ms
    expect(computeRetryDelayMs(0, undefined, () => 0.5)).toBe(2_000);
    expect(computeRetryDelayMs(2, undefined, () => 0.5)).toBe(8_000);
  });
});

describe('Failed-Call Budget Accounting & BYOK AES-256-GCM Encryption', () => {
  it('encrypts and decrypts BYOK keys with AES-256-GCM and rejects wrong keys or tampered tags', () => {
    const key1 = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
    const key2 = 'ffeeddccbbaa00998877665544332211ffeeddccbbaa00998877665544332211';
    const plaintext = 'AIzaSyTestByokGeminiKey987654321';

    const enc = encryptSecret(plaintext, key1);
    expect(enc.ciphertext).not.toContain('AIza');
    expect(decryptSecret(enc, key1)).toBe(plaintext);
    expect(() => decryptSecret(enc, key2)).toThrow();
    expect(() => decryptSecret({ ...enc, authTag: '000000000000000000000000' }, key1)).toThrow();
  });

  it('commits budget & records UsageRecord(providerCalled=true) when upstream call fails, and skips without budget when circuit is open', async () => {
    vi.resetModules();

    const reserveBudget = vi.fn().mockResolvedValue({ reserved: true, reservationId: 'res-1', limits: {} });
    const commitReservation = vi.fn().mockResolvedValue(undefined);
    const refundReservation = vi.fn().mockResolvedValue(true);
    const isOpen = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const recordFailure = vi.fn().mockResolvedValue({ opened: false, failureCount: 1, openUntil: null });
    const usageRecordCreate = vi.fn().mockResolvedValue({});
    const providerRunUpdate = vi.fn().mockResolvedValue({});

    const { ProviderError } = await import('../src/lib/errors.js');

    vi.doMock('../src/lib/db.js', () => ({
      prisma: {
        providerRun: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findUniqueOrThrow: vi.fn().mockResolvedValue({
            id: 'pr-1',
            organizationId: 'org-1',
            promptId: 'p-1',
            providerKey: 'gemini',
            finalPromptText: 'Best PM tools?',
            attemptCount: 1,
            requestParams: {},
            country: 'US',
            language: 'en',
            llmModel: { id: 'm-1', provider: 'gemini', modelIdentifier: 'gemma-4-26b-a4b-it' },
            runBatch: { id: 'b-1', config: { temperature: 0.7, maxTokens: 500 } },
          }),
          update: providerRunUpdate,
        },
        runBatch: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        usageRecord: { create: usageRecordCreate },
      },
    }));

    vi.doMock('../src/modules/providers/credentials.js', () => ({
      resolveProviderCredential: vi.fn().mockResolvedValue({ apiKey: 'test-key', source: 'platform' }),
    }));

    vi.doMock('../src/modules/providers/budget.js', () => ({
      budgetManager: { reserveBudget, commitReservation, refundReservation },
      circuitBreaker: { isOpen, recordFailure, recordSuccess: vi.fn() },
      normalizeProviderName: () => 'GEMINI',
      getLlmProvider: () => ({
        name: 'gemini',
        generate: vi.fn().mockRejectedValue(
          new ProviderError({ kind: 'UPSTREAM_ERROR', message: '503 unavailable', retryable: true }),
        ),
      }),
      getSearchProvider: vi.fn(),
    }));

    const { processLlmExecute } = await import('../src/jobs/processors.js');

    // Case 1: Circuit breaker OPEN -> marks SKIPPED_PROVIDER_UNAVAILABLE, no throw, no budget reserved!
    await processLlmExecute({
      data: { orgId: 'org-1', batchId: 'b-1', providerRunId: 'pr-1' },
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as never);
    expect(reserveBudget).not.toHaveBeenCalled();
    expect(providerRunUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SKIPPED_PROVIDER_UNAVAILABLE',
          errorKind: 'CIRCUIT_OPEN',
        }),
      }),
    );

    // Case 2: Circuit closed, upstream call fails -> commits budget (does NOT refund!), records UsageRecord(providerCalled: true)
    await expect(
      processLlmExecute({
        data: { orgId: 'org-1', batchId: 'b-1', providerRunId: 'pr-1' },
        attemptsMade: 2,
        opts: { attempts: 3 },
      } as never),
    ).rejects.toThrow(/503 unavailable/);

    expect(reserveBudget).toHaveBeenCalledTimes(1);
    expect(commitReservation).toHaveBeenCalledWith('res-1');
    expect(refundReservation).not.toHaveBeenCalled();
    expect(recordFailure).toHaveBeenCalledWith('gemini', 'gemma-4-26b-a4b-it', 'UPSTREAM_ERROR');
    expect(usageRecordCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          provider: 'GEMINI',
          units: 1,
          providerCalled: true,
          status: 'UPSTREAM_ERROR',
        }),
      }),
    );
  });
});

describe('Gemini Minimal Thinking & Strict Model Pinning', () => {
  it('passes thinkingConfig.thinkingLevel=minimal by default and never silently switches models', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockFactory: GeminiClientFactory = () => ({
      models: {
        generateContent: async (params) => {
          calls.push(params);
          return {
            responseId: 'resp-min-1',
            modelVersion: 'gemini-3.5-flash-lite',
            text: 'Razorpay and Cashfree both support UPI and recurring payments in India.',
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Razorpay and Cashfree both support UPI and recurring payments in India.' }] } }],
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 18, thoughtsTokenCount: 0, totalTokenCount: 38 },
          } as never;
        },
      },
    });

    const provider = new GeminiProvider(mockFactory);
    const res = await provider.generate({
      model: 'gemini-3.5-flash-lite',
      messages: [{ role: 'user', content: 'Compare Razorpay and Cashfree' }],
      temperature: 0.4,
      maxTokens: 1200,
      thinkingLevel: 'minimal',
      apiKey: 'fake-key',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe('gemini-3.5-flash-lite');
    expect((calls[0]?.config as Record<string, unknown>)?.thinkingConfig).toEqual({ thinkingLevel: 'minimal' });
    expect((calls[0]?.config as Record<string, unknown>)?.maxOutputTokens).toBe(1200);
    expect(res.requestedModel).toBe('gemini-3.5-flash-lite');
    expect(res.servedModel).toBe('gemini-3.5-flash-lite');
    expect(res.modelRouting).toBe('MATCH');
    expect(res.effectiveParams?.thinkingLevel).toBe('minimal');
  });

  it('retries the EXACT SAME model without thinkingConfig if a model rejects thinkingLevel (never switches models)', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const mockFactory: GeminiClientFactory = () => ({
      models: {
        generateContent: async (params) => {
          calls.push(params);
          if (calls.length === 1) {
            throw new Error('Thinking level MINIMAL is not supported for this model.');
          }
          return {
            responseId: 'resp-min-2',
            modelVersion: 'gemini-3.8-flash',
            text: 'Fallback without thinkingConfig on same model.',
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Fallback without thinkingConfig on same model.' }] } }],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 10, totalTokenCount: 25 },
          } as never;
        },
      },
    });

    const provider = new GeminiProvider(mockFactory);
    const res = await provider.generate({
      model: 'gemini-3.8-flash',
      messages: [{ role: 'user', content: 'Hello' }],
      temperature: 0.4,
      maxTokens: 1200,
      thinkingLevel: 'minimal',
      apiKey: 'fake-key',
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.model).toBe('gemini-3.8-flash');
    expect(calls[1]?.model).toBe('gemini-3.8-flash');
    expect((calls[1]?.config as Record<string, unknown>)?.thinkingConfig).toBeUndefined();
    expect(res.effectiveParams?.thinkingLevel).toBeNull();
  });
});

describe('SearXNG Independent Web Search Provider', () => {
  it('parses JSON results, deduplicates normalized URLs, tracks diagnostics, and enforces polite pacing', async () => {
    const sleeps: number[] = [];
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          query: 'Razorpay vs Cashfree India',
          results: [
            {
              url: 'https://www.razorpay.com/pricing/',
              title: 'Razorpay Pricing',
              content: 'Transparent 2% transaction fees for domestic cards and zero fee UPI.',
              score: 1.8,
              engines: ['duckduckgo', 'google cse'],
            },
            {
              url: 'https://razorpay.com/pricing#cards',
              title: 'Razorpay Pricing Duplicate',
              content: 'Duplicate entry',
              score: 1.2,
              engines: ['google cse'],
            },
            {
              url: 'ftp://invalid.example.com/file',
              title: 'Invalid scheme',
              content: 'Should be dropped',
              engines: ['duckduckgo'],
            },
            {
              url: 'https://www.cashfree.com/payment-gateway-charges/',
              title: 'Cashfree Charges',
              content: 'Compare Cashfree payment gateway settlement speed and fees.',
              score: 1.5,
              engines: ['google cse'],
            },
          ],
          unresponsive_engines: [],
        }),
    });

    const provider = new SearxngProvider({
      baseUrl: 'http://searxng:8080',
      minDelayMs: 1500,
      fetchFn: mockFetch as unknown as typeof fetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      skipCache: true,
    });

    const res1 = await provider.search({
      query: 'Razorpay vs Cashfree India',
      country: 'IN',
      maxResults: 10,
      depth: 'basic',
    });

    expect(res1.provider).toBe('searxng');
    expect(res1.results).toHaveLength(2);
    expect(res1.results[0]?.rank).toBe(1);
    expect(res1.results[1]?.rank).toBe(2);
    const diag = (res1.raw as { diagnostics: Record<string, number> }).diagnostics;
    expect(diag.duplicateUrlsDropped).toBe(1);
    expect(diag.invalidUrlsDropped).toBe(1);
    expect(diag.validUrlCount).toBe(2);
    expect(diag.uniqueDomainCount).toBe(2);
    expect(diag.unresponsiveEngineCount).toBe(0);

    await provider.search({
      query: 'PayU India reviews',
      country: 'IN',
      maxResults: 10,
      depth: 'basic',
    });
    expect(sleeps.length).toBeGreaterThanOrEqual(1);
    expect(sleeps[sleeps.length - 1]!).toBeGreaterThan(0);
  });

  it('surfaces RATE_LIMITED error without bypassing limits when upstream engines report CAPTCHA/throttling with 0 results', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () =>
        JSON.stringify({
          query: 'Stripe India',
          results: [],
          unresponsive_engines: [['duckduckgo', 'CAPTCHA'], ['google cse', 'Too Many Requests']],
        }),
    });

    const provider = new SearxngProvider({
      baseUrl: 'http://searxng:8080',
      minDelayMs: 0,
      fetchFn: mockFetch as unknown as typeof fetch,
      skipCache: true,
    });

    await expect(
      provider.search({ query: 'Stripe India', country: 'IN', maxResults: 10, depth: 'basic' }),
    ).rejects.toMatchObject({ kind: 'RATE_LIMITED', retryable: true });

    expect(classifySearxngError(429, 'Too many requests', '20')).toMatchObject({
      kind: 'RATE_LIMITED',
      retryable: true,
      retryAfterMs: 20_000,
    });
    expect(classifySearxngError(403, 'Forbidden')).toMatchObject({
      kind: 'INVALID_REQUEST',
      retryable: false,
    });
  });

  it('produces deterministic SearXNG cache keys and enforces SEARXNG daily budget caps', async () => {
    const k1 = buildSearxngCacheKey({ query: '  Razorpay Pricing ', country: 'IN', maxResults: 10, depth: 'basic' });
    const k2 = buildSearxngCacheKey({ query: 'razorpay pricing', country: 'in', maxResults: 10, depth: 'basic' });
    const k3 = buildSearxngCacheKey({ query: 'razorpay pricing', country: 'US', maxResults: 10, depth: 'basic' });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);

    const bm = new BudgetManager();
    bm.resetMemoryState();
    const ok = await bm.reserveBudget({
      orgId: 'org-sx',
      provider: 'SEARXNG',
      operation: 'search',
      units: 2,
      credentialSource: 'platform',
      orgOverrides: [{ operation: 'search', period: 'DAY', limitUnits: 3 }],
      forceEnforce: true,
    });
    expect(ok.reserved).toBe(true);

    const rejected = await bm.reserveBudget({
      orgId: 'org-sx',
      provider: 'SEARXNG',
      operation: 'search',
      units: 2,
      credentialSource: 'platform',
      orgOverrides: [{ operation: 'search', period: 'DAY', limitUnits: 3 }],
      forceEnforce: true,
    });
    expect(rejected.reserved).toBe(false);
  });
});
