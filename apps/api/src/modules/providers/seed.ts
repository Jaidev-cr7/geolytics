import { getEnv } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';

/**
 * Seeds configured OpenRouter free models and the pretrained baseline sentiment model
 * into PostgreSQL at startup. Supports 1 or more configured free models.
 */
export async function seedSystemDefaults(): Promise<void> {
  const env = getEnv();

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
      },
    });
  }

  // Ensure baseline sentiment model version exists and is active if no custom model is active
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
    { models: env.OPENROUTER_BENCHMARK_MODELS, providerMode: env.PROVIDER_MODE },
    'System defaults seeded',
  );
}
