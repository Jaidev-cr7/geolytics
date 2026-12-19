import { Router } from 'express';
import { getEnv } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { requirePlatformAdmin, requireRole } from '../../middleware/require-role.js';
import { budgetManager } from './budget.js';

export const providersRouter = Router({ mergeParams: true });

providersRouter.get('/models', async (_req, res, next) => {
  try {
    const models = await prisma.llmModel.findMany({
      where: { enabled: true, deprecatedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    res.json({ models });
  } catch (err) {
    next(err);
  }
});

providersRouter.get('/providers/status', requireRole('ADMIN'), requirePlatformAdmin, async (_req, res, next) => {
  try {
    const env = getEnv();
    const budgets = await budgetManager.getStatus();
    res.json({
      providerMode: env.PROVIDER_MODE,
      zeroCostDefault: true,
      openrouterConfigured: Boolean(env.OPENROUTER_API_KEY),
      tavilyConfigured: Boolean(env.TAVILY_API_KEY),
      budgets,
    });
  } catch (err) {
    next(err);
  }
});

providersRouter.get('/usage', requireRole('ADMIN'), requirePlatformAdmin, async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const records = await prisma.usageRecord.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const summary = records.reduce(
      (acc, r) => {
        if (r.provider === 'OPENROUTER') acc.openrouterRequests += r.units;
        if (r.provider === 'TAVILY') acc.tavilyCredits += r.units;
        acc.totalTokens += r.promptTokens + r.completionTokens;
        return acc;
      },
      { openrouterRequests: 0, tavilyCredits: 0, totalTokens: 0 },
    );
    res.json({ summary, records });
  } catch (err) {
    next(err);
  }
});
