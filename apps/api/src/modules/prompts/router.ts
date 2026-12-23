import { Router } from 'express';
import {
  createPersonaSchema,
  createPromptSchema,
  createTopicSchema,
  updatePromptSchema,
} from '@geolytics/shared';
import { z } from 'zod';
import { findSimilarPrompts, prisma, upsertPromptEmbedding } from '../../lib/db.js';
import { sha256Hex } from '../../lib/crypto.js';
import { Errors } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { mlClient } from '../ml/client.js';

export const promptsRouter = Router({ mergeParams: true });
export const personasRouter = Router({ mergeParams: true });
export const topicsRouter = Router({ mergeParams: true });

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

promptsRouter.get('/', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { topicId, personaId, targetBrandId, intent, active } = req.query;
    const prompts = await prisma.prompt.findMany({
      where: {
        organizationId: orgId,
        deletedAt: null,
        ...(typeof topicId === 'string' && topicId ? { topicId } : {}),
        ...(typeof personaId === 'string' && personaId ? { personaId } : {}),
        ...(typeof targetBrandId === 'string' && targetBrandId ? { targetBrandId } : {}),
        ...(typeof intent === 'string' && intent ? { intent: intent as never } : {}),
        ...(active === 'true' ? { isActive: true } : active === 'false' ? { isActive: false } : {}),
      },
      include: {
        topic: { select: { id: true, name: true } },
        persona: { select: { id: true, name: true } },
        targetBrand: { select: { id: true, name: true, kind: true, industry: true } },
        _count: { select: { aiResponses: true, searchRuns: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ prompts });
  } catch (err) {
    next(err);
  }
});

promptsRouter.post(
  '/check-duplicate',
  requireRole('ANALYST'),
  validateBody(z.object({ text: z.string().trim().min(5).max(1000) })),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const { text } = req.body as { text: string };
      const { embeddings } = await mlClient.embed([text]);
      const similar = embeddings[0]
        ? await findSimilarPrompts({
            organizationId: orgId,
            embedding: embeddings[0],
            minSimilarity: 0.85,
            limit: 5,
          })
        : [];
      const intentSuggestion = await mlClient.classifyIntent(text);
      res.json({
        hasDuplicate: similar.some((s) => s.similarity >= 0.92),
        similar,
        intentSuggestion,
      });
    } catch (err) {
      next(err);
    }
  },
);

promptsRouter.post(
  '/',
  requireRole('ANALYST'),
  validateBody(createPromptSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const body = req.body as {
        text: string;
        topicId?: string | null;
        personaId?: string | null;
        targetBrandId?: string | null;
        intent?:
          | 'INFORMATIONAL'
          | 'COMMERCIAL_INVESTIGATION'
          | 'TRANSACTIONAL'
          | 'NAVIGATIONAL'
          | 'LOCAL'
          | 'COMPARISON'
          | null;
        country: string;
        language: string;
        businessRelevance: number;
        personaInjection: boolean;
        isActive: boolean;
      };

      if (body.targetBrandId) {
        const brandExists = await prisma.brand.findFirst({
          where: { id: body.targetBrandId, organizationId: orgId, deletedAt: null },
          select: { id: true },
        });
        if (!brandExists) {
          return next(Errors.badRequest('Selected target brand does not exist in this organization'));
        }
      }

      const textHash = sha256Hex(body.text.trim().toLowerCase());
      const intentSuggestion = await mlClient.classifyIntent(body.text);

      const prompt = await prisma.prompt.create({
        data: {
          organizationId: orgId,
          text: body.text,
          textHash,
          topicId: body.topicId ?? null,
          personaId: body.personaId ?? null,
          targetBrandId: body.targetBrandId ?? null,
          intent: body.intent ?? intentSuggestion.intent,
          intentSuggested: intentSuggestion.intent,
          intentConfidence: intentSuggestion.confidence,
          country: body.country,
          language: body.language,
          businessRelevance: body.businessRelevance,
          personaInjection: body.personaInjection,
          isActive: body.isActive,
        },
        include: {
          topic: { select: { id: true, name: true } },
          persona: { select: { id: true, name: true } },
          targetBrand: { select: { id: true, name: true, kind: true, industry: true } },
        },
      });

      // Embed synchronously (best-effort) so duplicate/related queries work immediately
      let duplicates: Array<{ promptId: string; text: string; similarity: number }> = [];
      try {
        const { model, embeddings } = await mlClient.embed([prompt.text]);
        if (embeddings[0]) {
          duplicates = await findSimilarPrompts({
            organizationId: orgId,
            embedding: embeddings[0],
            excludePromptId: prompt.id,
            minSimilarity: 0.92,
            limit: 3,
          });
          await upsertPromptEmbedding({
            promptId: prompt.id,
            organizationId: orgId,
            modelName: model,
            textHash,
            embedding: embeddings[0],
          });
        }
      } catch (embedErr) {
        logger.warn({ err: embedErr, promptId: prompt.id }, 'Prompt embedding failed');
      }

      res.status(201).json({
        prompt,
        duplicateWarnings: duplicates,
      });
    } catch (err) {
      next(err);
    }
  },
);

promptsRouter.get('/:promptId', async (req, res, next) => {
  try {
    const prompt = await prisma.prompt.findFirst({
      where: { id: req.params.promptId, organizationId: req.org!.orgId, deletedAt: null },
      include: {
        topic: true,
        persona: true,
      },
    });
    if (!prompt) return next(Errors.notFound('Prompt not found'));
    res.json({ prompt });
  } catch (err) {
    next(err);
  }
});

promptsRouter.get('/:promptId/related', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const prompt = await prisma.prompt.findFirst({
      where: { id: req.params.promptId, organizationId: orgId, deletedAt: null },
    });
    if (!prompt) return next(Errors.notFound('Prompt not found'));

    const { embeddings } = await mlClient.embed([prompt.text]);
    const related = embeddings[0]
      ? await findSimilarPrompts({
          organizationId: orgId,
          embedding: embeddings[0],
          excludePromptId: prompt.id,
          minSimilarity: 0.6,
          limit: 5,
        })
      : [];
    res.json({ related });
  } catch (err) {
    next(err);
  }
});

promptsRouter.get('/:promptId/history', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const prompt = await prisma.prompt.findFirst({
      where: { id: req.params.promptId, organizationId: orgId, deletedAt: null },
    });
    if (!prompt) return next(Errors.notFound('Prompt not found'));

    const [responses, searchRuns] = await Promise.all([
      prisma.aiResponse.findMany({
        where: { organizationId: orgId, promptId: prompt.id },
        include: {
          features: true,
          mentions: {
            where: { isAccepted: true },
            include: {
              brand: { select: { id: true, name: true, kind: true } },
              predictions: true,
            },
          },
          citations: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.searchRun.findMany({
        where: { organizationId: orgId, promptId: prompt.id },
        include: {
          results: {
            include: { webSource: true },
            orderBy: { rank: 'asc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    res.json({
      prompt,
      llmResponses: {
        evidenceType: 'LLM_BENCHMARK',
        items: responses,
      },
      webSearchRuns: {
        evidenceType: 'WEB_SEARCH',
        items: searchRuns,
      },
    });
  } catch (err) {
    next(err);
  }
});

promptsRouter.patch(
  '/:promptId',
  requireRole('ANALYST'),
  validateBody(updatePromptSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const existing = await prisma.prompt.findFirst({
        where: { id: req.params.promptId, organizationId: orgId, deletedAt: null },
      });
      if (!existing) return next(Errors.notFound('Prompt not found'));

      const body = req.body as Record<string, unknown>;
      if (typeof body.targetBrandId === 'string' && body.targetBrandId) {
        const brandExists = await prisma.brand.findFirst({
          where: { id: body.targetBrandId, organizationId: orgId, deletedAt: null },
          select: { id: true },
        });
        if (!brandExists) {
          return next(Errors.badRequest('Selected target brand does not exist in this organization'));
        }
      }
      const nextText = typeof body.text === 'string' ? body.text : existing.text;
      const nextHash = sha256Hex(nextText.trim().toLowerCase());

      const updated = await prisma.prompt.update({
        where: { id: existing.id },
        data: { ...body, textHash: nextHash },
        include: {
          topic: true,
          persona: true,
          targetBrand: { select: { id: true, name: true, kind: true, industry: true } },
        },
      });

      res.json({ prompt: updated });
    } catch (err) {
      next(err);
    }
  },
);

promptsRouter.delete('/:promptId', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const existing = await prisma.prompt.findFirst({
      where: { id: req.params.promptId, organizationId: req.org!.orgId, deletedAt: null },
    });
    if (!existing) return next(Errors.notFound('Prompt not found'));
    await prisma.prompt.update({
      where: { id: existing.id },
      data: { deletedAt: new Date(), isActive: false },
    });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Personas
// ---------------------------------------------------------------------------

personasRouter.get('/', async (req, res, next) => {
  try {
    const personas = await prisma.persona.findMany({
      where: { organizationId: req.org!.orgId },
      orderBy: { name: 'asc' },
    });
    res.json({ personas });
  } catch (err) {
    next(err);
  }
});

personasRouter.post(
  '/',
  requireRole('ANALYST'),
  validateBody(createPersonaSchema),
  async (req, res, next) => {
    try {
      const persona = await prisma.persona.create({
        data: { organizationId: req.org!.orgId, ...req.body },
      });
      res.status(201).json({ persona });
    } catch (err) {
      next(err);
    }
  },
);

personasRouter.delete('/:personaId', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const existing = await prisma.persona.findFirst({
      where: { id: req.params.personaId, organizationId: req.org!.orgId },
    });
    if (!existing) return next(Errors.notFound('Persona not found'));
    await prisma.persona.delete({ where: { id: existing.id } });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Topics
// ---------------------------------------------------------------------------

topicsRouter.get('/', async (req, res, next) => {
  try {
    const topics = await prisma.topic.findMany({
      where: { organizationId: req.org!.orgId },
      include: { _count: { select: { prompts: true } } },
      orderBy: { name: 'asc' },
    });
    res.json({ topics });
  } catch (err) {
    next(err);
  }
});

topicsRouter.post(
  '/',
  requireRole('ANALYST'),
  validateBody(createTopicSchema),
  async (req, res, next) => {
    try {
      const topic = await prisma.topic.create({
        data: { organizationId: req.org!.orgId, ...req.body },
      });
      res.status(201).json({ topic });
    } catch (err) {
      next(err);
    }
  },
);

topicsRouter.delete('/:topicId', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const existing = await prisma.topic.findFirst({
      where: { id: req.params.topicId, organizationId: req.org!.orgId },
    });
    if (!existing) return next(Errors.notFound('Topic not found'));
    await prisma.topic.delete({ where: { id: existing.id } });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
