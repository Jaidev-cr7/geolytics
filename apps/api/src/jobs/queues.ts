import { FlowProducer, Queue } from 'bullmq';
import { getEnv } from '../config/env.js';

function getConnection() {
  const url = new URL(getEnv().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port) || 6379,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    maxRetriesPerRequest: null as null,
  };
}

export const QUEUE_NAMES = {
  LLM_EXECUTE: 'llm-execute',
  WEB_SEARCH: 'web-search',
  ANALYSIS: 'analysis',
  BATCH_FINALIZE: 'batch-finalize',
  OPPORTUNITIES: 'opportunities',
  CONTENT: 'content',
  SITE_AUDIT: 'site-audit',
} as const;

let queuesCache: {
  llmExecute: Queue;
  webSearch: Queue;
  analysis: Queue;
  batchFinalize: Queue;
  opportunities: Queue;
  content: Queue;
  siteAudit: Queue;
  flowProducer: FlowProducer;
} | null = null;

export function getQueues() {
  if (!queuesCache) {
    const connection = getConnection();
    const defaultJobOptions = {
      removeOnComplete: { age: 86400, count: 500 },
      removeOnFail: { age: 604800, count: 500 },
    };
    queuesCache = {
      llmExecute: new Queue(QUEUE_NAMES.LLM_EXECUTE, { connection, defaultJobOptions }),
      webSearch: new Queue(QUEUE_NAMES.WEB_SEARCH, { connection, defaultJobOptions }),
      analysis: new Queue(QUEUE_NAMES.ANALYSIS, { connection, defaultJobOptions }),
      batchFinalize: new Queue(QUEUE_NAMES.BATCH_FINALIZE, { connection, defaultJobOptions }),
      opportunities: new Queue(QUEUE_NAMES.OPPORTUNITIES, { connection, defaultJobOptions }),
      content: new Queue(QUEUE_NAMES.CONTENT, { connection, defaultJobOptions }),
      siteAudit: new Queue(QUEUE_NAMES.SITE_AUDIT, { connection, defaultJobOptions }),
      flowProducer: new FlowProducer({ connection }),
    };
  }
  return queuesCache;
}

export function getBullConnection() {
  return getConnection();
}
