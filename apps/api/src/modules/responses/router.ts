import { Router } from 'express';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';

export const responsesRouter = Router({ mergeParams: true });

responsesRouter.get('/', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { promptId, model, requestedModel, provider, from, to } = req.query;
    const responses = await prisma.aiResponse.findMany({
      where: {
        organizationId: orgId,
        ...(typeof promptId === 'string' && promptId ? { promptId } : {}),
        ...(typeof model === 'string' && model ? { servedModel: model } : {}),
        ...(typeof requestedModel === 'string' && requestedModel ? { requestedModel } : {}),
        ...(typeof provider === 'string' && provider ? { provider } : {}),
        ...(typeof from === 'string' || typeof to === 'string'
          ? {
              createdAt: {
                ...(typeof from === 'string' && from ? { gte: new Date(from) } : {}),
                ...(typeof to === 'string' && to ? { lte: new Date(to) } : {}),
              },
            }
          : {}),
      },
      include: {
        prompt: { select: { id: true, text: true } },
        features: true,
        mentions: {
          where: { isAccepted: true, supersededAt: null },
          include: {
            brand: { select: { id: true, name: true, kind: true } },
            predictions: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ evidenceType: 'LLM_BENCHMARK', responses });
  } catch (err) {
    next(err);
  }
});

responsesRouter.get('/:responseId', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const response = await prisma.aiResponse.findFirst({
      where: { id: req.params.responseId, organizationId: orgId },
      include: {
        prompt: true,
        providerRun: {
          select: {
            runBatchId: true,
            repetitionIndex: true,
            finalPromptText: true,
            providerKey: true,
            requestParams: true,
          },
        },
        features: true,
        citations: true,
        mentions: {
          where: { supersededAt: null },
          include: {
            brand: { select: { id: true, name: true, kind: true } },
            predictions: {
              include: { modelVersion: { select: { name: true, version: true, kind: true } } },
            },
          },
          orderBy: { charStart: 'asc' },
        },
      },
    });
    if (!response) return next(Errors.notFound('Response not found'));

    // Fetch independent web-search evidence from the same batch & prompt (kept strictly separate)
    const searchRuns = await prisma.searchRun.findMany({
      where: {
        organizationId: orgId,
        runBatchId: response.providerRun.runBatchId,
        promptId: response.promptId,
      },
      include: {
        results: {
          include: {
            webSource: true,
            mentions: {
              where: { supersededAt: null, isAccepted: true },
              include: {
                brand: { select: { id: true, name: true, kind: true } },
                predictions: true,
              },
            },
          },
          orderBy: { rank: 'asc' },
        },
      },
      orderBy: [{ providerKey: 'asc' }, { repetitionIndex: 'asc' }],
    });

    const primarySearchRun = searchRuns[0] ?? null;

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      provider: response.provider,
      requestedModel: response.requestedModel,
      servedModel: response.servedModel,
      modelRouting: response.modelRouting,
      groundingMetadata: response.groundingMetadata,
      response,
      sources: {
        providerCitations: {
          evidenceType: 'PROVIDER_CITATION',
          items: response.citations.filter((c) => c.evidenceType === 'PROVIDER_CITATION'),
        },
        searchGrounding: {
          evidenceType: 'SEARCH_GROUNDING',
          groundingMetadata: response.groundingMetadata ?? null,
          items: response.citations.filter((c) => c.evidenceType === 'SEARCH_GROUNDING'),
        },
        modelStatedUrls: {
          evidenceType: 'MODEL_STATED_URL',
          items: response.citations.filter((c) => c.evidenceType === 'MODEL_STATED_URL'),
        },
        webSearchEvidence: {
          evidenceType: 'WEB_SEARCH',
          searchRunId: primarySearchRun?.id ?? null,
          status: primarySearchRun?.status ?? null,
          items: primarySearchRun?.results ?? [],
          runs: searchRuns.map((sr) => ({
            id: sr.id,
            providerKey: sr.providerKey,
            repetitionIndex: sr.repetitionIndex,
            status: sr.status,
            cacheHit: sr.cacheHit,
            analyzedAt: sr.analyzedAt,
            results: sr.results,
          })),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});
