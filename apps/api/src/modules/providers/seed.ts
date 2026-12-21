import { getEnv, getGeminiModels } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';

function formatGeminiDisplayName(modelId: string): string {
  if (modelId === 'gemini-3.5-flash-lite') {
    return 'Gemini 3.5 Flash-Lite (Google Gemini API · Primary)';
  }
  if (modelId === 'gemini-3.1-flash-lite') {
    return 'Gemini 3.1 Flash-Lite (Google Gemini API · Secondary)';
  }
  if (modelId === 'gemma-4-26b-a4b-it') {
    return 'Gemma 4 26B A4B IT (Google Gemini API)';
  }
  const pretty = modelId
    .replace(/^models\//, '')
    .split('-')
    .map((part) => (part.length <= 3 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join(' ');
  return `${pretty} (Google Gemini API)`;
}

/**
 * Seeds direct Google Gemini / Gemma default models, optional OpenRouter models
 * (only when configured or preserving existing historical rows), and the pretrained
 * baseline sentiment model (without disrupting any active custom sentiment model).
 */
export async function seedSystemDefaults(): Promise<void> {
  const env = getEnv();
  const geminiModels = getGeminiModels(env);

  // 1. Seed configured Google Gemini default models as enabled
  for (const modelId of geminiModels) {
    await prisma.llmModel.upsert({
      where: {
        provider_modelIdentifier: {
          provider: 'gemini',
          modelIdentifier: modelId,
        },
      },
      update: {
        displayName: formatGeminiDisplayName(modelId),
        enabled: true,
        deprecatedAt: null,
      },
      create: {
        provider: 'gemini',
        modelIdentifier: modelId,
        displayName: formatGeminiDisplayName(modelId),
        isFree: modelId.toLowerCase().includes('gemma') || modelId.toLowerCase().includes('flash'),
        enabled: true,
        capabilities: {},
      },
    });
  }

  // Keep older Gemini models in DB for historical provenance, but disable ones not in GEMINI_BENCHMARK_MODELS
  await prisma.llmModel.updateMany({
    where: {
      provider: 'gemini',
      modelIdentifier: { notIn: geminiModels },
    },
    data: { enabled: false },
  });

  // 2. Keep OpenRouter models strictly optional:
  // Only seed when OPENROUTER_API_KEY AND OPENROUTER_BENCHMARK_MODELS are explicitly configured.
  // Never delete historical OpenRouter LlmModel rows already present in DB!
  const shouldSeedOpenRouter =
    Boolean(env.OPENROUTER_API_KEY.trim()) && env.OPENROUTER_BENCHMARK_MODELS.length > 0;

  if (shouldSeedOpenRouter) {
    for (const modelId of env.OPENROUTER_BENCHMARK_MODELS) {
      const displayName = modelId.split('/').pop()?.replace(/:free$/, ' (Free)') ?? modelId;
      await prisma.llmModel.upsert({
        where: {
          provider_modelIdentifier: {
            provider: 'openrouter',
            modelIdentifier: modelId,
          },
        },
        update: { enabled: true },
        create: {
          provider: 'openrouter',
          modelIdentifier: modelId,
          displayName,
          isFree: modelId.endsWith(':free'),
          enabled: true,
          capabilities: {},
        },
      });
    }
  } else {
    // Keep historical OpenRouter rows intact, but disable them when OpenRouter is not configured
    await prisma.llmModel.updateMany({
      where: { provider: 'openrouter' },
      data: { enabled: false },
    });
  }

  // 3. Preserve active custom sentiment model & pretrained baseline fallback
  const existingActive = await prisma.modelVersion.findFirst({
    where: { task: 'SENTIMENT', status: 'ACTIVE' },
  });

  await prisma.modelVersion.upsert({
    where: {
      task_name_version: {
        task: 'SENTIMENT',
        name: 'distilbert-baseline',
        version: 'baseline-v1',
      },
    },
    update: {},
    create: {
      task: 'SENTIMENT',
      name: 'distilbert-baseline',
      version: 'baseline-v1',
      kind: 'BASELINE',
      baseModel: env.HF_BASELINE_SENTIMENT_MODEL,
      labelMap: { 0: 'POSITIVE', 1: 'NEGATIVE', 2: 'NEUTRAL', 3: 'MIXED' },
      inputFormatVersion: 1,
      metrics: {
        note: 'Pretrained 3-class DistilBERT baseline with documented mixed-sentiment threshold rule.',
      },
      status: existingActive ? 'RETIRED' : 'ACTIVE',
      activatedAt: existingActive ? null : new Date(),
    },
  });

  logger.info(
    {
      defaultProvider: env.DEFAULT_LLM_PROVIDER,
      geminiModels,
      openrouterSeeded: shouldSeedOpenRouter,
      providerMode: env.PROVIDER_MODE,
    },
    'System defaults seeded',
  );
}
