import { Router } from 'express';
import {
  BYOK_PROVIDERS,
  upsertByokKeySchema,
  upsertProviderBudgetSchema,
  type ByokProvider,
} from '@geolytics/shared';
import { getEnv, getGeminiModels } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { requirePlatformAdmin, requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { budgetManager, circuitBreaker } from './budget.js';
import {
  deleteOrganizationApiKey,
  listOrganizationApiKeys,
  resolveProviderCredential,
  upsertOrganizationApiKey,
} from './credentials.js';
import { probeGeminiCapabilities } from './gemini.js';

export const providersRouter = Router({ mergeParams: true });

providersRouter.get('/models', async (_req, res, next) => {
  try {
    const env = getEnv();
    const models = await prisma.llmModel.findMany({
      where: { enabled: true, deprecatedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    // Sort default provider models first while preserving creation order within each provider
    const sorted = [...models].sort((a, b) => {
      const aDef = a.provider === env.DEFAULT_LLM_PROVIDER ? 0 : 1;
      const bDef = b.provider === env.DEFAULT_LLM_PROVIDER ? 0 : 1;
      return aDef - bDef;
    });
    res.json({
      defaultProvider: env.DEFAULT_LLM_PROVIDER,
      models: sorted,
    });
  } catch (err) {
    next(err);
  }
});

providersRouter.get(
  '/providers/status',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  async (req, res, next) => {
    try {
      const env = getEnv();
      const orgId = req.org!.orgId;
      const [budgets, circuitBreakers, orgKeys] = await Promise.all([
        budgetManager.getStatus(orgId),
        circuitBreaker.getStatus(),
        listOrganizationApiKeys(orgId),
      ]);

      const byokProviders = orgKeys.map((k) => k.provider);
      res.json({
        providerMode: env.PROVIDER_MODE,
        defaultProvider: env.DEFAULT_LLM_PROVIDER,
        defaultSearchProvider: env.DEFAULT_SEARCH_PROVIDER,
        allowByokOnly: env.ALLOW_BYOK_ONLY,
        zeroCostDefault:
          env.DEFAULT_LLM_PROVIDER === 'gemini' ||
          env.DEFAULT_LLM_PROVIDER === 'openrouter',
        geminiConfigured: Boolean(env.GEMINI_API_KEY.trim()) || byokProviders.includes('GEMINI'),
        searxngConfigured: Boolean(env.SEARXNG_BASE_URL.trim()),
        openrouterConfigured:
          Boolean(env.OPENROUTER_API_KEY.trim()) || byokProviders.includes('OPENROUTER'),
        tavilyConfigured: Boolean(env.TAVILY_API_KEY.trim()) || byokProviders.includes('TAVILY'),
        providers: {
          gemini: {
            platformKeyConfigured: Boolean(env.GEMINI_API_KEY.trim()),
            byokConfigured: byokProviders.includes('GEMINI'),
            defaultModel: env.GEMINI_MODEL,
            benchmarkModels: getGeminiModels(env),
            thinkingLevel: env.GEMINI_THINKING_LEVEL,
            groundingEnabled: env.GEMINI_GROUNDING_ENABLED,
          },
          searxng: {
            configured: Boolean(env.SEARXNG_BASE_URL.trim()),
            baseUrl: env.SEARXNG_BASE_URL,
            cacheTtlSeconds: env.SEARXNG_CACHE_TTL_SECONDS,
            minDelayMs: env.SEARXNG_MIN_DELAY_MS,
          },
          openrouter: {
            platformKeyConfigured: Boolean(env.OPENROUTER_API_KEY.trim()),
            byokConfigured: byokProviders.includes('OPENROUTER'),
            benchmarkModels: env.OPENROUTER_BENCHMARK_MODELS,
          },
          tavily: {
            platformKeyConfigured: Boolean(env.TAVILY_API_KEY.trim()),
            byokConfigured: byokProviders.includes('TAVILY'),
            legacyOnly: env.DEFAULT_SEARCH_PROVIDER !== 'tavily',
          },
        },
        circuitBreakers,
        budgets,
      });
    } catch (err) {
      next(err);
    }
  },
);

providersRouter.get(
  '/usage',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const records = await prisma.usageRecord.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      const summary = records.reduce(
        (acc, r) => {
          if (r.provider === 'GEMINI') acc.geminiRequests += r.units;
          if (r.provider === 'OPENROUTER') acc.openrouterRequests += r.units;
          if (r.provider === 'SEARXNG') acc.searxngRequests += r.units;
          if (r.provider === 'TAVILY') acc.tavilyCredits += r.units;
          if (r.credentialSource === 'byok') acc.byokRequests += r.units;
          else acc.platformRequests += r.units;
          if (r.providerCalled && r.status !== 'SUCCEEDED' && r.status !== 'CACHE_HIT') {
            acc.failedProviderCalls += 1;
          }
          acc.totalTokens += r.promptTokens + r.completionTokens;
          return acc;
        },
        {
          geminiRequests: 0,
          openrouterRequests: 0,
          searxngRequests: 0,
          tavilyCredits: 0,
          totalTokens: 0,
          byokRequests: 0,
          platformRequests: 0,
          failedProviderCalls: 0,
        },
      );
      res.json({ summary, records });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// Organization-Admin BYOK Credentials CRUD (AES-256-GCM encrypted; never returns plaintext)
// ============================================================================

providersRouter.get('/providers/keys', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const keys = await listOrganizationApiKeys(req.org!.orgId);
    res.json({ keys });
  } catch (err) {
    next(err);
  }
});

providersRouter.put(
  '/providers/keys',
  requireRole('ADMIN'),
  validateBody(upsertByokKeySchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const { provider, apiKey } = req.body as { provider: ByokProvider; apiKey: string };
      const saved = await upsertOrganizationApiKey({
        organizationId: orgId,
        provider,
        apiKey,
        actorUserId: req.auth!.userId,
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'provider_key.upserted',
        targetType: 'organization_api_key',
        targetId: saved.id,
        metadata: {
          provider: saved.provider,
          last4: saved.last4,
          keyVersion: saved.keyVersion,
        },
        req,
      });

      res.json({ key: saved });
    } catch (err) {
      next(err);
    }
  },
);

providersRouter.delete('/providers/keys/:provider', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const rawProvider = String(req.params.provider ?? '').trim().toUpperCase();
    if (!(BYOK_PROVIDERS as readonly string[]).includes(rawProvider)) {
      return next(
        Errors.badRequest(
          `Unsupported provider "${req.params.provider}". Allowed: ${BYOK_PROVIDERS.join(', ')}`,
        ),
      );
    }
    const provider = rawProvider as ByokProvider;
    await deleteOrganizationApiKey(orgId, provider);

    await recordAuditEvent({
      organizationId: orgId,
      actorUserId: req.auth!.userId,
      action: 'provider_key.deleted',
      targetType: 'organization_api_key',
      metadata: { provider },
      req,
    });

    res.json({ deleted: true, provider });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Organization / Platform Admin Budget Overrides
// ============================================================================

providersRouter.get('/providers/budgets', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const [overrides, effective] = await Promise.all([
      prisma.providerBudget.findMany({
        where: { organizationId: orgId },
        orderBy: [{ provider: 'asc' }, { operation: 'asc' }, { period: 'asc' }],
      }),
      budgetManager.getStatus(orgId),
    ]);
    res.json({ overrides, effective });
  } catch (err) {
    next(err);
  }
});

providersRouter.put(
  '/providers/budgets',
  requireRole('ADMIN'),
  validateBody(upsertProviderBudgetSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const { provider, operation, period, limitUnits } = req.body as {
        provider: ByokProvider | 'SEARXNG';
        operation: 'benchmark' | 'generation' | 'search' | 'grounding';
        period: 'DAY' | 'MONTH';
        limitUnits: number;
      };

      const budget = await prisma.providerBudget.upsert({
        where: {
          organizationId_provider_operation_period: {
            organizationId: orgId,
            provider,
            operation,
            period,
          },
        },
        update: {
          limitUnits,
          updatedBy: req.auth!.userId,
        },
        create: {
          organizationId: orgId,
          provider,
          operation,
          period,
          limitUnits,
          updatedBy: req.auth!.userId,
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'provider_budget.upserted',
        targetType: 'provider_budget',
        targetId: budget.id,
        metadata: { provider, operation, period, limitUnits },
        req,
      });

      const effective = await budgetManager.getStatus(orgId);
      res.json({ budget, effective });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// Platform-Admin Controlled Gemini Capability Probe
// ============================================================================

providersRouter.post(
  '/providers/gemini/probe',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  async (req, res, next) => {
    try {
      const env = getEnv();
      const orgId = req.org!.orgId;
      const requestedModel =
        typeof (req.body as { model?: unknown })?.model === 'string' &&
        (req.body as { model: string }).model.trim()
          ? (req.body as { model: string }).model.trim()
          : env.GEMINI_MODEL;

      const cred = await resolveProviderCredential(orgId, 'GEMINI');
      const apiKey = cred.apiKey ?? (env.GEMINI_API_KEY.trim() || null);
      if (!apiKey) {
        return next(
          Errors.badRequest(
            'No GEMINI_API_KEY configured (neither organization BYOK nor platform environment) to run capability probe.',
          ),
        );
      }

      const probe = await probeGeminiCapabilities({
        apiKey,
        model: requestedModel,
      });

      const capabilitiesPayload = {
        probedAt: probe.probedAt,
        generationSupported: probe.generation.supported,
        servedModel: probe.generation.servedModel ?? null,
        modelRouting: probe.generation.modelRouting ?? null,
        googleSearchGrounding: probe.googleSearchGrounding.supported,
        groundingReturnedCitations: probe.googleSearchGrounding.returnedCitations,
        groundingErrorKind: probe.googleSearchGrounding.errorKind ?? null,
      };

      const healthStatus = probe.generation.supported
        ? 'HEALTHY'
        : (probe.generation.errorKind ?? 'UNHEALTHY');

      await prisma.llmModel.updateMany({
        where: {
          provider: 'gemini',
          modelIdentifier: requestedModel,
        },
        data: {
          capabilities: capabilitiesPayload as never,
          lastHealthCheckAt: new Date(probe.probedAt),
          lastHealthStatus: healthStatus,
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'provider.gemini_probed',
        targetType: 'llm_model',
        metadata: {
          model: requestedModel,
          generationSupported: probe.generation.supported,
          googleSearchGrounding: probe.googleSearchGrounding.supported,
          credentialSource: cred.source,
        },
        req,
      });

      res.json({ probe, capabilities: capabilitiesPayload });
    } catch (err) {
      next(err);
    }
  },
);
