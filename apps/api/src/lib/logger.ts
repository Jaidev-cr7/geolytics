import pino from 'pino';
import { getEnv } from '../config/env.js';

const env = getEnv();

/**
 * Structured JSON logger with automatic redaction of credentials, cookies, and tokens.
 */
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'req.headers["x-internal-token"]',
      'req.headers["x-goog-api-key"]',
      '*.password',
      '*.passwordHash',
      '*.apiKey',
      '*.token',
      '*.GEMINI_API_KEY',
      '*.OPENROUTER_API_KEY',
      '*.TAVILY_API_KEY',
    ],
    censor: '[REDACTED]',
  },
});
