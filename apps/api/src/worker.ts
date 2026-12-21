import { Worker } from 'bullmq';
import { getEnv } from './config/env.js';
import { prisma } from './lib/db.js';
import { ProviderError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { closeRedis } from './lib/redis.js';
import {
  processAnalyzeResponse,
  processBatchFinalize,
  processLlmExecute,
  processOpportunitiesScore,
  processSearchExecute,
  processSiteAudit,
} from './jobs/processors.js';
import { getBullConnection, QUEUE_NAMES } from './jobs/queues.js';
import { computeRetryDelayMs } from './modules/providers/types.js';

function providerBackoffStrategy(attemptsMade: number, _type?: string, err?: Error): number {
  const retryAfterMs = err instanceof ProviderError ? err.retryAfterMs : undefined;
  return computeRetryDelayMs(attemptsMade, retryAfterMs);
}

async function startWorker(): Promise<void> {
  const env = getEnv();
  const connection = getBullConnection();
  const llmRpmLimit =
    env.DEFAULT_LLM_PROVIDER === 'gemini' ? env.GEMINI_RPM_LIMIT : env.OPENROUTER_RPM_LIMIT;

  const workers = [
    new Worker(QUEUE_NAMES.LLM_EXECUTE, processLlmExecute, {
      connection,
      concurrency: 1,
      lockDuration: 120000,
      limiter: { max: llmRpmLimit, duration: 60000 },
      settings: {
        backoffStrategy: providerBackoffStrategy,
      },
    }),
    new Worker(QUEUE_NAMES.WEB_SEARCH, processSearchExecute, {
      connection,
      concurrency: 1,
      limiter: { max: 30, duration: 60000 },
      settings: {
        backoffStrategy: providerBackoffStrategy,
      },
    }),
    new Worker(QUEUE_NAMES.ANALYSIS, processAnalyzeResponse, {
      connection,
      concurrency: 4,
    }),
    new Worker(QUEUE_NAMES.BATCH_FINALIZE, processBatchFinalize, {
      connection,
      concurrency: 2,
    }),
    new Worker(QUEUE_NAMES.OPPORTUNITIES, processOpportunitiesScore, {
      connection,
      concurrency: 1,
    }),
    new Worker(QUEUE_NAMES.SITE_AUDIT, processSiteAudit, {
      connection,
      concurrency: 1,
      lockDuration: 180000,
    }),
  ];

  for (const w of workers) {
    w.on('failed', (job, err) => {
      logger.error({ queue: w.name, jobId: job?.id, err: err.message }, 'Job failed');
    });
  }

  logger.info(
    {
      queues: Object.values(QUEUE_NAMES),
      providerMode: env.PROVIDER_MODE,
      defaultProvider: env.DEFAULT_LLM_PROVIDER,
      defaultSearchProvider: env.DEFAULT_SEARCH_PROVIDER,
      llmRpmLimit,
      searxngMinDelayMs: env.SEARXNG_MIN_DELAY_MS,
    },
    'GEOlytics worker started',
  );

  const shutdown = async () => {
    logger.info('Shutting down worker gracefully...');
    await Promise.all(workers.map((w) => w.close()));
    await prisma.$disconnect();
    await closeRedis();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startWorker().catch((err) => {
  logger.fatal({ err }, 'Worker crashed on startup');
  process.exit(1);
});
