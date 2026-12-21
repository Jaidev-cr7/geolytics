import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { sha256Hex } from '../src/lib/crypto.js';
import { createPinnedLookup } from '../src/lib/ssrf-guard.js';
import {
  BENCHMARK_SYSTEM_PROMPT,
  BENCHMARK_SYSTEM_PROMPT_VERSION,
  classifyModelRouting,
} from '../src/modules/providers/types.js';

describe('Production Secret Guardrails (Audit Finding #14)', () => {
  const validProdEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PROVIDER_MODE: 'fixture',
    SESSION_SECRET: 'prod-unique-session-secret-with-high-entropy-9f8e7d6c5b4a',
    MASTER_ENCRYPTION_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    ML_SERVICE_TOKEN: 'prod-unique-ml-token-8829a1b2c3d4e5f6',
  };

  it('rejects missing or placeholder default secrets when NODE_ENV=production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production', PROVIDER_MODE: 'fixture' })).toThrow(
      /Refusing to start in production/,
    );

    expect(() =>
      loadEnv({
        ...validProdEnv,
        SESSION_SECRET: 'dev_session_secret_do_not_use_in_production_12345',
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      loadEnv({
        ...validProdEnv,
        MASTER_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      }),
    ).toThrow(/MASTER_ENCRYPTION_KEY/);

    expect(() =>
      loadEnv({
        ...validProdEnv,
        ML_SERVICE_TOKEN: 'dev_internal_ml_service_token_12345',
      }),
    ).toThrow(/ML_SERVICE_TOKEN/);

    expect(() =>
      loadEnv({
        ...validProdEnv,
        MASTER_ENCRYPTION_KEY: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).toThrow(/MASTER_ENCRYPTION_KEY/);
  });

  it('accepts strong explicit non-default secrets in production and requires GEMINI_API_KEY in live mode unless ALLOW_BYOK_ONLY=true', () => {
    const parsed = loadEnv(validProdEnv);
    expect(parsed.NODE_ENV).toBe('production');
    expect(parsed.DEFAULT_LLM_PROVIDER).toBe('gemini');
    expect(parsed.DEFAULT_SEARCH_PROVIDER).toBe('searxng');
    expect(parsed.GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(parsed.GEMINI_THINKING_LEVEL).toBe('minimal');
    expect(parsed.DEFAULT_BENCHMARK_MAX_TOKENS).toBe(1200);

    expect(() =>
      loadEnv({
        ...validProdEnv,
        PROVIDER_MODE: 'live',
        DEFAULT_LLM_PROVIDER: 'gemini',
        GEMINI_API_KEY: '',
        ALLOW_BYOK_ONLY: 'false',
      }),
    ).toThrow(/GEMINI_API_KEY is required/);

    const byokOnly = loadEnv({
      ...validProdEnv,
      PROVIDER_MODE: 'live',
      DEFAULT_LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: '',
      ALLOW_BYOK_ONLY: 'true',
    });
    expect(byokOnly.ALLOW_BYOK_ONLY).toBe(true);
  });
});

describe('Model Routing Classification', () => {
  it('classifies MATCH, VARIANT, MISMATCH, and UNKNOWN accurately', () => {
    expect(classifyModelRouting('gemma-4-26b-a4b-it', 'gemma-4-26b-a4b-it')).toBe('MATCH');
    expect(classifyModelRouting('models/gemma-4-26b-a4b-it', 'gemma-4-26b-a4b-it')).toBe('MATCH');
    expect(classifyModelRouting('gemma-4-26b-a4b-it', 'gemma-4-26b-a4b-it-001')).toBe('VARIANT');
    expect(
      classifyModelRouting('meta-llama/llama-3.3-70b-instruct:free', 'meta-llama/llama-3.3-70b-instruct'),
    ).toBe('VARIANT');
    expect(classifyModelRouting('google/gemma-4-26b-a4b-it', 'gemma-4-26b-a4b-it')).toBe('VARIANT');
    expect(classifyModelRouting('gemma-4-26b-a4b-it', 'gemini-2.5-flash')).toBe('MISMATCH');
    expect(classifyModelRouting('gemma-4-26b-a4b-it', null)).toBe('UNKNOWN');
    expect(classifyModelRouting('gemma-4-26b-a4b-it', '')).toBe('UNKNOWN');
  });
});

describe('Canonical BenchmarkConfig Hashing', () => {
  function computeBenchmarkHash(input: {
    temperature: number;
    maxTokens: number;
    seed?: number | null;
    repetitions: number;
    includeSearch: boolean;
    searchProviders: string[];
    searchRepetitions: number;
    useGrounding: boolean;
    models: Array<{ provider: string; modelIdentifier: string }>;
    prompts: Array<{
      id: string;
      textHash: string;
      country: string;
      language: string;
      personaInjection: boolean;
    }>;
  }): string {
    const payload = {
      systemPromptVersion: BENCHMARK_SYSTEM_PROMPT_VERSION,
      systemPromptText: BENCHMARK_SYSTEM_PROMPT,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      seed: input.seed ?? null,
      repetitions: input.repetitions,
      includeSearch: input.includeSearch,
      searchProviders: [...input.searchProviders].sort(),
      searchRepetitions: input.searchRepetitions,
      useGrounding: input.useGrounding,
      models: [...input.models].sort((a, b) =>
        `${a.provider}:${a.modelIdentifier}`.localeCompare(`${b.provider}:${b.modelIdentifier}`),
      ),
      prompts: [...input.prompts].sort((a, b) => a.id.localeCompare(b.id)),
    };
    return sha256Hex(JSON.stringify(payload));
  }

  it('is order-invariant over models/prompts and changes when any benchmark parameter changes', () => {
    const base = {
      temperature: 0.7,
      maxTokens: 800,
      seed: 42,
      repetitions: 3,
      includeSearch: true,
      searchProviders: ['tavily'],
      searchRepetitions: 1,
      useGrounding: false,
      models: [
        { provider: 'gemini', modelIdentifier: 'gemma-4-26b-a4b-it' },
        { provider: 'openrouter', modelIdentifier: 'meta-llama/llama-3.3-70b-instruct:free' },
      ],
      prompts: [
        { id: 'p-1', textHash: 'h1', country: 'US', language: 'en', personaInjection: false },
        { id: 'p-2', textHash: 'h2', country: 'DE', language: 'de', personaInjection: true },
      ],
    };

    const reordered = {
      ...base,
      models: [...base.models].reverse(),
      prompts: [...base.prompts].reverse(),
    };

    const hBase = computeBenchmarkHash(base);
    expect(computeBenchmarkHash(reordered)).toBe(hBase);

    // Changing any experimental parameter MUST produce a distinct config hash
    expect(computeBenchmarkHash({ ...base, temperature: 0.2 })).not.toBe(hBase);
    expect(computeBenchmarkHash({ ...base, repetitions: 1 })).not.toBe(hBase);
    expect(computeBenchmarkHash({ ...base, useGrounding: true })).not.toBe(hBase);
    expect(computeBenchmarkHash({ ...base, seed: 99 })).not.toBe(hBase);
    expect(
      computeBenchmarkHash({
        ...base,
        prompts: [
          { ...base.prompts[0]!, country: 'GB' },
          base.prompts[1]!,
        ],
      }),
    ).not.toBe(hBase);
  });
});

describe('IP-Pinned SSRF Lookup (Audit Finding #13)', () => {
  it('pins DNS lookup to the pre-validated public IP and rejects mismatched hosts or blocked IPs', async () => {
    const lookup = createPinnedLookup({
      hostname: 'example.com',
      pinnedIp: '93.184.216.34',
      family: 4,
    });

    const single = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      lookup('example.com', {}, (err, address, family) => {
        if (err) reject(err);
        else resolve({ address: String(address), family: Number(family) });
      });
    });
    expect(single).toEqual({ address: '93.184.216.34', family: 4 });

    const all = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      lookup('example.com', { all: true }, (err, addresses) => {
        if (err) reject(err);
        else resolve(addresses as unknown as Array<{ address: string; family: number }>);
      });
    });
    expect(all).toEqual([{ address: '93.184.216.34', family: 4 }]);

    await expect(
      new Promise((resolve, reject) => {
        lookup('rebind-evil.example.com', {}, (err, address) => {
          if (err) reject(err);
          else resolve(address);
        });
      }),
    ).rejects.toThrow(/Unexpected host/);

    const blockedLookup = createPinnedLookup({
      hostname: 'example.com',
      pinnedIp: '127.0.0.1',
      family: 4,
    });
    await expect(
      new Promise((resolve, reject) => {
        blockedLookup('example.com', {}, (err, address) => {
          if (err) reject(err);
          else resolve(address);
        });
      }),
    ).rejects.toThrow(/blocked/i);
  });
});

describe('Non-Destructive Re-Analysis (Audit Finding #1)', () => {
  it('supersedes prior BrandMentions instead of deleting them and snapshots existing ResponseFeature', async () => {
    vi.resetModules();

    const brandMentionDeleteMany = vi.fn();
    const sentimentPredictionDeleteMany = vi.fn();
    const brandMentionUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const brandMentionCreate = vi.fn().mockResolvedValue({
      id: 'new-mention-1',
      brandId: 'brand-1',
      contextText: 'AcmeCloud is great for teams.',
    });
    const sentimentPredictionUpsert = vi.fn().mockResolvedValue({});
    const responseFeatureSnapshotCreate = vi.fn().mockResolvedValue({});
    const responseFeatureUpsert = vi.fn().mockResolvedValue({});
    const responseCitationDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const responseCitationCreateMany = vi.fn().mockResolvedValue({ count: 0 });
    const aiResponseUpdate = vi.fn().mockResolvedValue({});

    const existingFeature = {
      aiResponseId: 'resp-1',
      analyzerVersion: 'v1',
      answerFormat: 'RANKED_LIST',
      mentionedBrandIds: ['brand-1'],
      brandRanks: { 'brand-1': 1 },
      mentionCounts: { 'brand-1': 1 },
      wordCount: 10,
      createdAt: new Date('2026-12-01T00:00:00Z'),
    };

    const mockTx = {
      brandMention: {
        updateMany: brandMentionUpdateMany,
        create: brandMentionCreate,
        deleteMany: brandMentionDeleteMany,
      },
      sentimentPrediction: {
        deleteMany: sentimentPredictionDeleteMany,
      },
      responseFeature: {
        findUnique: vi.fn().mockResolvedValue(existingFeature),
        upsert: responseFeatureUpsert,
      },
      responseFeatureSnapshot: {
        create: responseFeatureSnapshotCreate,
      },
      aiResponse: {
        update: aiResponseUpdate,
      },
    };

    vi.doMock('../src/lib/db.js', () => ({
      prisma: {
        aiResponse: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'resp-1',
            organizationId: 'org-1',
            promptId: 'prompt-1',
            provider: 'gemini',
            requestedModel: 'gemma-4-26b-a4b-it',
            servedModel: 'gemma-4-26b-a4b-it',
            analyzerVersion: 'v2',
            textRaw: '1. AcmeCloud is great for teams.',
            textPlain: '1. AcmeCloud is great for teams.',
            createdAt: new Date('2026-12-05T10:00:00Z'),
          }),
          update: aiResponseUpdate,
        },
        brand: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'brand-1', name: 'AcmeCloud', description: 'PM tool', aliases: [] },
          ]),
        },
        modelVersion: {
          findFirst: vi.fn().mockResolvedValue({ id: 'mv-1', task: 'SENTIMENT', status: 'ACTIVE' }),
        },
        brandMention: {
          deleteMany: brandMentionDeleteMany,
          updateMany: brandMentionUpdateMany,
        },
        sentimentPrediction: {
          deleteMany: sentimentPredictionDeleteMany,
          upsert: sentimentPredictionUpsert,
        },
        responseCitation: {
          deleteMany: responseCitationDeleteMany,
          createMany: responseCitationCreateMany,
        },
        $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
      },
    }));

    vi.doMock('../src/modules/ml/client.js', () => ({
      extractRegistrableDomain: vi.fn(() => ({ domain: 'example.com' })),
      mlClient: {
        extractEntities: vi.fn().mockResolvedValue([
          {
            brand_id: 'brand-1',
            alias_id: null,
            matched_text: 'AcmeCloud',
            char_start: 3,
            char_end: 12,
            sentence_text: 'AcmeCloud is great for teams.',
            context_text: 'AcmeCloud is great for teams.',
            match_type: 'EXACT',
            confidence: 0.98,
          },
        ]),
        detectAspects: vi.fn().mockResolvedValue(['GENERAL']),
        predictSentiment: vi.fn().mockResolvedValue([
          {
            label: 'POSITIVE',
            probabilities: { POSITIVE: 0.92, NEGATIVE: 0.02, NEUTRAL: 0.05, MIXED: 0.01 },
            confidence: 0.92,
          },
        ]),
      },
    }));

    const { processAnalyzeResponse } = await import('../src/jobs/processors.js');
    await processAnalyzeResponse({
      data: { orgId: 'org-1', aiResponseId: 'resp-1' },
    } as never);

    // Must NEVER destructively delete BrandMention or SentimentPrediction
    expect(brandMentionDeleteMany).not.toHaveBeenCalled();
    expect(sentimentPredictionDeleteMany).not.toHaveBeenCalled();

    // Must supersede previous active mentions via updateMany({ data: { supersededAt: Date } })
    expect(brandMentionUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          aiResponseId: 'resp-1',
          sourceType: 'AI_RESPONSE',
          supersededAt: null,
        }),
        data: expect.objectContaining({ supersededAt: expect.any(Date) }),
      }),
    );

    // Must snapshot existing ResponseFeature before updating
    expect(responseFeatureSnapshotCreate).toHaveBeenCalledTimes(1);
    expect(responseFeatureUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          provider: 'gemini',
          requestedModel: 'gemma-4-26b-a4b-it',
          analyzerVersion: 'v2',
        }),
      }),
    );
  });
});
