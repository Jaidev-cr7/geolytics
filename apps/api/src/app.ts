import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Router } from 'express';
import helmet from 'helmet';
import { getEnv } from './config/env.js';
import { prisma } from './lib/db.js';
import { getRedis } from './lib/redis.js';
import { requireAuth } from './middleware/auth.js';
import { requireCsrf } from './middleware/csrf.js';
import { errorHandler } from './middleware/error-handler.js';
import { requireOrgContext } from './middleware/org-context.js';
import { apiRateLimiter } from './middleware/rate-limit.js';
import { analyticsRouter } from './modules/analytics/router.js';
import { mlAdminRouter } from './modules/annotations/router.js';
import { auditsRouter } from './modules/audits/router.js';
import { authRouter } from './modules/auth/router.js';
import { brandsRouter } from './modules/brands/router.js';
import { contentRouter } from './modules/content/router.js';
import { mlClient } from './modules/ml/client.js';
import { opportunitiesRouter } from './modules/opportunities/router.js';
import { orgsRouter } from './modules/orgs/router.js';
import { personasRouter, promptsRouter, topicsRouter } from './modules/prompts/router.js';
import { providersRouter } from './modules/providers/router.js';
import { responsesRouter } from './modules/responses/router.js';
import { runsRouter } from './modules/runs/router.js';

export function createApp(): express.Express {
  const env = getEnv();
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  if (env.NODE_ENV !== 'production') {
    app.use(
      cors({
        origin: env.CORS_ORIGIN,
        credentials: true,
      }),
    );
  }
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.use((req, res, next) => {
    req.requestId = req.header('x-request-id') ?? crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });

  app.use(apiRateLimiter);

  const v1 = Router();

  // Health & readiness
  v1.get('/health', (_req, res) => {
    res.json({ status: 'ok', providerMode: env.PROVIDER_MODE });
  });

  v1.get('/health/ready', async (_req, res) => {
    const checks = { db: false, redis: false, ml: false };
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.db = true;
    } catch {
      checks.db = false;
    }
    try {
      const pong = await getRedis().ping();
      checks.redis = pong === 'PONG';
    } catch {
      checks.redis = false;
    }
    checks.ml = await mlClient.health();

    const ok = checks.db && checks.redis && checks.ml;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', checks });
  });

  v1.use('/auth', authRouter);
  v1.use('/orgs', orgsRouter);

  // Organization-scoped routes (every route enforces auth + CSRF + org membership)
  const orgScoped = Router({ mergeParams: true });
  orgScoped.use(requireAuth, requireCsrf, requireOrgContext);

  orgScoped.use('/brands', brandsRouter);
  orgScoped.use('/prompts', promptsRouter);
  orgScoped.use('/personas', personasRouter);
  orgScoped.use('/topics', topicsRouter);
  orgScoped.use('/runs', runsRouter);
  orgScoped.use('/responses', responsesRouter);
  orgScoped.use('/analytics', analyticsRouter);
  orgScoped.use('/opportunities', opportunitiesRouter);
  orgScoped.use('/briefs', contentRouter);
  orgScoped.use('/audits', auditsRouter);
  orgScoped.use('/', providersRouter);
  orgScoped.use('/', mlAdminRouter);

  v1.use('/orgs/:orgId', orgScoped);

  app.use('/api/v1', v1);
  app.use(errorHandler);

  return app;
}
