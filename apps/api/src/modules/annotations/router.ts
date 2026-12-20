import crypto from 'node:crypto';
import { Router } from 'express';
import {
  adjudicateTaskSchema,
  annotationExportSchema,
  createAnnotationTasksSchema,
  createGoldSetSchema,
  submitAnnotationLabelSchema,
} from '@geolytics/shared';
import type { Aspect, Prisma, SentimentLabel } from '@prisma/client';
import { z } from 'zod';
import { sha256Hex } from '../../lib/crypto.js';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { requirePlatformAdmin, requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import {
  mlClient,
  type BaselinePredictionInput,
  type CanonicalSentimentLabel,
  type EvaluationItemInput,
} from '../ml/client.js';
import { computeGoldSetAgreement, getLatestLabelsByReviewer } from './agreement.js';
import {
  sampleForActiveLearning,
  sampleForGoldEvaluation,
  type SamplingCandidate,
} from './sampling.js';

export const mlAdminRouter = Router({ mergeParams: true });

function csvEscape(val: unknown): string {
  let s = val === null || val === undefined ? '' : String(val);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) except plain numeric literals
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

interface MentionForSampling {
  id: string;
  brandId: string;
  sourceType: 'AI_RESPONSE' | 'SEARCH_RESULT';
  aiResponseId: string | null;
  searchResultId: string | null;
  matchedText: string;
  contextText: string;
  brand: { name: string };
  aiResponse: {
    id: string;
    promptId: string;
    servedModel: string;
    provider: string;
  } | null;
  searchResult: {
    id: string;
    searchRun: {
      promptId: string;
      providerKey: string;
    };
  } | null;
  predictions: Array<{
    aspect: Aspect;
    label: SentimentLabel;
    confidence: number;
    probabilities: Prisma.JsonValue;
    modelVersion?: {
      id: string;
      name: string;
      version: string;
      kind: string;
    };
  }>;
}

interface EnrichedCandidate extends SamplingCandidate {
  mention: MentionForSampling;
}

function resolveMentionProvider(m: MentionForSampling): string {
  if (m.sourceType === 'AI_RESPONSE') {
    return m.aiResponse?.provider || 'unknown';
  }
  return m.searchResult?.searchRun?.providerKey || 'tavily';
}

function mentionToCandidate(m: MentionForSampling): EnrichedCandidate {
  const pred = m.predictions[0];
  return {
    id: m.id,
    brandId: m.brandId,
    brandName: m.brand.name,
    predictedClass: pred?.label ?? 'NEUTRAL',
    confidence: typeof pred?.confidence === 'number' ? pred.confidence : 0.5,
    sourceType: m.sourceType,
    provider: resolveMentionProvider(m),
    aspect: pred?.aspect ?? 'GENERAL',
    mention: m,
  };
}

function formatModelPrediction(
  pred:
    | {
        aspect: Aspect;
        label: SentimentLabel;
        confidence: number;
        probabilities: Prisma.JsonValue;
        modelVersion?: {
          id: string;
          name: string;
          version: string;
          kind: string;
        };
      }
    | undefined,
) {
  if (!pred) return null;
  return {
    label: pred.label,
    confidence: pred.confidence,
    probabilities: pred.probabilities,
    aspect: pred.aspect,
    modelVersion: pred.modelVersion
      ? {
          id: pred.modelVersion.id,
          name: pred.modelVersion.name,
          version: pred.modelVersion.version,
          kind: pred.modelVersion.kind,
        }
      : null,
  };
}

const exportBodySchema = annotationExportSchema.extend({
  minPerClass: z.number().int().min(0).max(100).optional(),
  excludeMentionIds: z.array(z.string().uuid()).max(5000).optional(),
});

/**
 * Exports real active brand-mention sentences as CSV with an empty `label` column.
 * Queries the COMPLETE eligible dataset (no recency cutoff) and routes cleanly between
 * unbiased stratified `GOLD_EVALUATION` sampling and uncertainty-prioritized `ACTIVE_LEARNING`.
 */
mlAdminRouter.post(
  '/annotations/export',
  requireRole('ADMIN'),
  validateBody(exportBodySchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const {
        targetCount,
        includeSearchSnippets,
        purpose,
        seed,
        minPerClass,
        excludeMentionIds,
      } = req.body as z.infer<typeof exportBodySchema>;

      const previousExports = await prisma.annotationExport.findMany({
        where: { organizationId: orgId },
        select: { mentionIds: true },
      });
      const excludedIds = new Set<string>(excludeMentionIds ?? []);
      for (const ex of previousExports) {
        for (const id of ex.mentionIds) excludedIds.add(id);
      }

      // Query ALL eligible active mentions (NO take: targetCount * 3 recency cutoff!)
      const mentions = await prisma.brandMention.findMany({
        where: {
          organizationId: orgId,
          isAccepted: true,
          supersededAt: null,
          ...(includeSearchSnippets ? {} : { sourceType: 'AI_RESPONSE' }),
          ...(excludedIds.size > 0 ? { id: { notIn: Array.from(excludedIds) } } : {}),
        },
        include: {
          brand: { select: { name: true } },
          aiResponse: { select: { id: true, promptId: true, servedModel: true, provider: true } },
          searchResult: {
            select: {
              id: true,
              searchRun: { select: { promptId: true, providerKey: true } },
            },
          },
          predictions: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { id: 'asc' },
      });

      const candidates = mentions.map((m) => mentionToCandidate(m as MentionForSampling));

      const sampled =
        purpose === 'ACTIVE_LEARNING'
          ? sampleForActiveLearning(candidates, { targetCount, seed })
          : sampleForGoldEvaluation(candidates, {
              targetCount,
              minPerClass: minPerClass ?? 25,
              seed,
            });

      const header = [
        'sample_id',
        'text',
        'target_brand',
        'aspect',
        'label',
        'response_id',
        'provider',
        'prompt_id',
        'model',
        'mention_text',
        'stratum_key',
        'purpose',
        'annotator',
        'confidence',
        'notes',
      ].join(',');

      const rows = sampled.selected.map(({ item, stratumKey }) => {
        const m = item.mention;
        const pred = m.predictions[0];
        const responseId = m.aiResponseId ?? m.searchResultId ?? '';
        const provider = resolveMentionProvider(m);
        const promptId = m.aiResponse?.promptId ?? m.searchResult?.searchRun.promptId ?? '';
        const model =
          m.sourceType === 'AI_RESPONSE'
            ? (m.aiResponse?.servedModel ?? 'unknown')
            : provider;
        return [
          m.id,
          m.contextText,
          m.brand.name,
          pred?.aspect ?? 'GENERAL',
          '', // label intentionally empty — human annotator fills this in
          responseId,
          provider,
          promptId,
          model,
          m.matchedText,
          stratumKey,
          purpose,
          '',
          '',
          '',
        ]
          .map(csvEscape)
          .join(',');
      });

      const csv = [header, ...rows].join('\n');
      const fileSha256 = sha256Hex(csv);

      const exportRecord = await prisma.annotationExport.create({
        data: {
          organizationId: orgId,
          createdBy: req.auth!.userId,
          sampleCount: sampled.selected.length,
          strategy: toJsonValue({
            ...sampled.samplingPlan,
            includeSearchSnippets,
            excludedPriorCount: excludedIds.size,
          }),
          fileSha256,
          mentionIds: sampled.selected.map((s) => s.item.id),
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'annotations.exported',
        targetType: 'annotation_export',
        targetId: exportRecord.id,
        metadata: {
          purpose,
          strategy: sampled.samplingPlan.strategy,
          sampleCount: sampled.selected.length,
          eligiblePopulationCount: candidates.length,
          fileSha256,
        },
        req,
      });

      res.json({
        exportRecord,
        samplingPlan: sampled.samplingPlan,
        csv,
      });
    } catch (err) {
      next(err);
    }
  },
);

mlAdminRouter.get('/annotations/exports', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const exports = await prisma.annotationExport.findMany({
      where: { organizationId: req.org!.orgId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    res.json({ exports });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Blind Human Annotation Workflow (ANALYST+ for review, ADMIN for adjudication/Gold Sets)
// ============================================================================

/**
 * Samples eligible active BrandMentions into frozen AnnotationTask rows.
 */
mlAdminRouter.post(
  '/annotations/tasks/sample',
  requireRole('ANALYST'),
  validateBody(createAnnotationTasksSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const {
        purpose,
        targetCount,
        includeSearchSnippets,
        minPerClass,
        seed,
        excludeMentionIds,
      } = req.body as z.infer<typeof createAnnotationTasksSchema>;

      const existingTasks = await prisma.annotationTask.findMany({
        where: { organizationId: orgId, purpose },
        select: { brandMentionId: true },
      });
      const excludedIds = new Set<string>(excludeMentionIds ?? []);
      for (const t of existingTasks) excludedIds.add(t.brandMentionId);

      // Query ALL eligible active mentions (supersededAt: null, isAccepted: true)
      const mentions = await prisma.brandMention.findMany({
        where: {
          organizationId: orgId,
          isAccepted: true,
          supersededAt: null,
          ...(includeSearchSnippets ? {} : { sourceType: 'AI_RESPONSE' }),
          ...(excludedIds.size > 0 ? { id: { notIn: Array.from(excludedIds) } } : {}),
        },
        include: {
          brand: { select: { name: true } },
          aiResponse: { select: { id: true, promptId: true, servedModel: true, provider: true } },
          searchResult: {
            select: {
              id: true,
              searchRun: { select: { promptId: true, providerKey: true } },
            },
          },
          predictions: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { id: 'asc' },
      });

      const candidates = mentions.map((m) => mentionToCandidate(m as MentionForSampling));

      const sampled =
        purpose === 'ACTIVE_LEARNING'
          ? sampleForActiveLearning(candidates, { targetCount, seed })
          : sampleForGoldEvaluation(candidates, { targetCount, minPerClass, seed });

      const samplingBatchId = crypto.randomUUID();

      if (sampled.selected.length > 0) {
        await prisma.annotationTask.createMany({
          data: sampled.selected.map(({ item, stratumKey }) => {
            const m = item.mention;
            const pred = m.predictions[0];
            const provider = resolveMentionProvider(m);
            const promptId =
              m.aiResponse?.promptId ?? m.searchResult?.searchRun.promptId ?? null;
            return {
              organizationId: orgId,
              purpose,
              brandMentionId: m.id,
              aspect: (pred?.aspect ?? 'GENERAL') as Aspect,
              frozenText: m.contextText,
              frozenTarget: m.brand.name,
              sourceType: m.sourceType,
              sourceRef: toJsonValue({
                aiResponseId: m.aiResponseId,
                searchResultId: m.searchResultId,
                promptId,
                provider,
                servedModel:
                  m.sourceType === 'AI_RESPONSE'
                    ? (m.aiResponse?.servedModel ?? null)
                    : null,
                matchedText: m.matchedText,
                samplingStrategy: sampled.samplingPlan.strategy,
                samplingSeed: sampled.samplingPlan.seed,
              }),
              stratumKey,
              samplingBatchId,
              status: 'PENDING',
            };
          }),
          skipDuplicates: true,
        });
      }

      const createdTasks = await prisma.annotationTask.findMany({
        where: { organizationId: orgId, samplingBatchId },
        orderBy: { createdAt: 'asc' },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'annotations.tasks_sampled',
        targetType: 'annotation_task_batch',
        targetId: samplingBatchId,
        metadata: {
          purpose,
          strategy: sampled.samplingPlan.strategy,
          createdCount: createdTasks.length,
          eligiblePopulationCount: candidates.length,
          seed: sampled.samplingPlan.seed,
        },
        req,
      });

      // Model predictions are intentionally omitted so first-pass review remains strictly blind
      res.status(201).json({
        samplingBatchId,
        purpose,
        createdCount: createdTasks.length,
        samplingPlan: sampled.samplingPlan,
        tasks: createdTasks.map((t) => ({
          id: t.id,
          purpose: t.purpose,
          aspect: t.aspect,
          frozenText: t.frozenText,
          frozenTarget: t.frozenTarget,
          sourceType: t.sourceType,
          sourceRef: t.sourceRef,
          stratumKey: t.stratumKey,
          samplingBatchId: t.samplingBatchId,
          status: t.status,
          createdAt: t.createdAt,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

const listTasksQuerySchema = z.object({
  purpose: z.enum(['GOLD_EVALUATION', 'ACTIVE_LEARNING']).optional(),
  status: z
    .enum(['PENDING', 'NEEDS_SECOND_REVIEW', 'NEEDS_ADJUDICATION', 'RESOLVED', 'EXCLUDED'])
    .optional(),
  blind: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v !== 'false'),
  unlabeledByMe: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Lists annotation tasks with strict blind-review protection:
 * model predictions and other reviewers' labels are stripped for any task the current user
 * has not yet labeled (unless adjudicating a NEEDS_ADJUDICATION task as ADMIN).
 */
mlAdminRouter.get('/annotations/tasks', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const parsed = listTasksQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return next(Errors.badRequest('Invalid query parameters', parsed.error.flatten()));
    }
    const { purpose, status, blind, unlabeledByMe, limit, offset } = parsed.data;
    const orgId = req.org!.orgId;
    const userId = req.auth!.userId;
    const isOrgAdmin = req.org!.role === 'ADMIN';

    const where: Prisma.AnnotationTaskWhereInput = {
      organizationId: orgId,
      ...(purpose ? { purpose } : {}),
      ...(status ? { status } : {}),
      ...(unlabeledByMe
        ? {
            labels: { none: { reviewerId: userId } },
            status: { in: ['PENDING', 'NEEDS_SECOND_REVIEW'] },
          }
        : {}),
    };

    const [tasks, total, statusCountsRaw] = await Promise.all([
      prisma.annotationTask.findMany({
        where,
        include: {
          labels: { orderBy: { createdAt: 'asc' } },
          adjudication: true,
          brandMention: {
            include: {
              predictions: {
                orderBy: { createdAt: 'desc' },
                take: 1,
                include: {
                  modelVersion: { select: { id: true, name: true, version: true, kind: true } },
                },
              },
            },
          },
        },
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        take: limit,
        skip: offset,
      }),
      prisma.annotationTask.count({ where }),
      prisma.annotationTask.groupBy({
        by: ['status'],
        where: { organizationId: orgId, ...(purpose ? { purpose } : {}) },
        _count: { _all: true },
      }),
    ]);

    const statusCounts: Record<string, number> = {
      PENDING: 0,
      NEEDS_SECOND_REVIEW: 0,
      NEEDS_ADJUDICATION: 0,
      RESOLVED: 0,
      EXCLUDED: 0,
    };
    for (const row of statusCountsRaw) {
      statusCounts[row.status] = row._count._all;
    }

    const formatted = tasks.map((task) => {
      const latestByReviewer = getLatestLabelsByReviewer(task.labels);
      const userHasLabeled = latestByReviewer.has(userId);
      const isAdjudicating = task.status === 'NEEDS_ADJUDICATION' && isOrgAdmin;
      const canReveal =
        userHasLabeled ||
        isAdjudicating ||
        (!blind && isOrgAdmin && task.status === 'RESOLVED');

      const latestPred = task.brandMention.predictions[0];

      return {
        id: task.id,
        purpose: task.purpose,
        brandMentionId: task.brandMentionId,
        aspect: task.aspect,
        frozenText: task.frozenText,
        frozenTarget: task.frozenTarget,
        sourceType: task.sourceType,
        sourceRef: task.sourceRef,
        stratumKey: task.stratumKey,
        samplingBatchId: task.samplingBatchId,
        status: task.status,
        finalLabel: canReveal ? task.finalLabel : null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        blindMode: !canReveal,
        userHasLabeled,
        distinctReviewerCount: latestByReviewer.size,
        myLabel: latestByReviewer.get(userId) ?? null,
        labels: canReveal ? task.labels : [],
        latestLabels: canReveal ? Array.from(latestByReviewer.values()) : [],
        adjudication: canReveal ? task.adjudication : null,
        modelPrediction: canReveal ? formatModelPrediction(latestPred) : null,
      };
    });

    res.json({
      tasks: formatted,
      total,
      limit,
      offset,
      statusCounts,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Returns a single annotation task while strictly enforcing the BLIND FIRST-PASS RULE:
 * if the current user has NOT submitted a label on this task yet, DO NOT return the
 * model prediction or other reviewers' labels (except when an ADMIN is adjudicating
 * a `NEEDS_ADJUDICATION` task).
 */
mlAdminRouter.get('/annotations/tasks/:taskId', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const userId = req.auth!.userId;
    const isOrgAdmin = req.org!.role === 'ADMIN';

    const task = await prisma.annotationTask.findFirst({
      where: { id: req.params.taskId, organizationId: orgId },
      include: {
        labels: { orderBy: { createdAt: 'asc' } },
        adjudication: true,
        brandMention: {
          include: {
            predictions: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              include: {
                modelVersion: { select: { id: true, name: true, version: true, kind: true } },
              },
            },
          },
        },
      },
    });
    if (!task) {
      return next(Errors.notFound('Annotation task not found'));
    }

    const latestByReviewer = getLatestLabelsByReviewer(task.labels);
    const userHasLabeled = latestByReviewer.has(userId);
    const isAdjudicating = task.status === 'NEEDS_ADJUDICATION' && isOrgAdmin;
    const canReveal = userHasLabeled || isAdjudicating;

    const latestPred = task.brandMention.predictions[0];

    res.json({
      task: {
        id: task.id,
        purpose: task.purpose,
        brandMentionId: task.brandMentionId,
        aspect: task.aspect,
        frozenText: task.frozenText,
        frozenTarget: task.frozenTarget,
        sourceType: task.sourceType,
        sourceRef: task.sourceRef,
        stratumKey: task.stratumKey,
        samplingBatchId: task.samplingBatchId,
        status: task.status,
        finalLabel: canReveal ? task.finalLabel : null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        blindMode: !canReveal,
        userHasLabeled,
        distinctReviewerCount: latestByReviewer.size,
        myLabel: latestByReviewer.get(userId) ?? null,
        labels: canReveal ? task.labels : [],
        latestLabels: canReveal ? Array.from(latestByReviewer.values()) : [],
        adjudication: canReveal ? task.adjudication : null,
        modelPrediction: canReveal ? formatModelPrediction(latestPred) : null,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Append-only human label submission.
 * - First submission by a reviewer is blind (`modelPredictionShown: false`).
 * - Revisions by the same reviewer append a new row setting `supersedesId` to their previous label.
 * - Supports 2+ independent reviewers:
 *   - 1st distinct reviewer -> `NEEDS_SECOND_REVIEW`
 *   - 2nd distinct reviewer agreeing -> `RESOLVED` + `finalLabel`
 *   - 2nd distinct reviewer disagreeing -> `NEEDS_ADJUDICATION`
 * - Reveals the model prediction & confidence AFTER submission for transparency.
 */
mlAdminRouter.post(
  '/annotations/tasks/:taskId/labels',
  requireRole('ANALYST'),
  validateBody(submitAnnotationLabelSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const userId = req.auth!.userId;
      const { label, confidence, unsure, comment } = req.body as z.infer<
        typeof submitAnnotationLabelSchema
      >;

      const task = await prisma.annotationTask.findFirst({
        where: { id: req.params.taskId, organizationId: orgId },
        include: {
          labels: { orderBy: { createdAt: 'asc' } },
          adjudication: true,
          goldItems: {
            include: { goldSet: { select: { id: true, status: true, name: true, version: true } } },
          },
          brandMention: {
            include: {
              predictions: {
                orderBy: { createdAt: 'desc' },
                take: 1,
                include: {
                  modelVersion: { select: { id: true, name: true, version: true, kind: true } },
                },
              },
            },
          },
        },
      });

      if (!task) {
        return next(Errors.notFound('Annotation task not found'));
      }
      if (task.status === 'EXCLUDED') {
        return next(Errors.badRequest('Cannot submit a label for an excluded annotation task'));
      }
      if (task.goldItems.some((gi) => gi.goldSet.status === 'FROZEN')) {
        return next(
          Errors.conflict('Task belongs to a FROZEN Gold Set and cannot be modified'),
        );
      }

      const existingLatestByReviewer = getLatestLabelsByReviewer(task.labels);
      const prevUserLabel = existingLatestByReviewer.get(userId) ?? null;
      const reviewRound = prevUserLabel
        ? prevUserLabel.reviewRound
        : existingLatestByReviewer.size + 1;

      const createdLabel = await prisma.annotationLabel.create({
        data: {
          organizationId: orgId,
          taskId: task.id,
          reviewerId: userId,
          reviewRound,
          label,
          confidence,
          unsure,
          comment: comment ?? '',
          source: 'HUMAN',
          supersedesId: prevUserLabel?.id ?? null,
          modelPredictionShown: Boolean(prevUserLabel),
        },
      });

      // Recompute status from all latest non-superseded reviewer labels
      const allLabels = [...task.labels, createdLabel];
      const latestByReviewer = getLatestLabelsByReviewer(allLabels);

      let nextStatus = task.status;
      let nextFinalLabel: SentimentLabel | null = task.finalLabel;

      if (task.adjudication) {
        nextStatus = 'RESOLVED';
        nextFinalLabel = task.adjudication.label;
      } else if (latestByReviewer.size === 1) {
        nextStatus = 'NEEDS_SECOND_REVIEW';
        nextFinalLabel = null;
      } else if (latestByReviewer.size >= 2) {
        const uniqueLabels = new Set(Array.from(latestByReviewer.values()).map((l) => l.label));
        if (uniqueLabels.size === 1) {
          nextStatus = 'RESOLVED';
          nextFinalLabel = Array.from(uniqueLabels)[0]!;
        } else {
          nextStatus = 'NEEDS_ADJUDICATION';
          nextFinalLabel = null;
        }
      }

      const updatedTask = await prisma.annotationTask.update({
        where: { id: task.id },
        data: {
          status: nextStatus,
          finalLabel: nextFinalLabel,
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        action: 'annotations.label_submitted',
        targetType: 'annotation_task',
        targetId: task.id,
        metadata: {
          labelId: createdLabel.id,
          label,
          reviewRound,
          supersedesId: createdLabel.supersedesId,
          resultingStatus: nextStatus,
          distinctReviewers: latestByReviewer.size,
        },
        req,
      });

      const revealedPrediction = formatModelPrediction(task.brandMention.predictions[0]);

      res.status(201).json({
        label: createdLabel,
        task: {
          ...updatedTask,
          distinctReviewerCount: latestByReviewer.size,
          latestLabels: Array.from(latestByReviewer.values()),
        },
        modelPrediction: revealedPrediction,
        modelAgreement: revealedPrediction ? revealedPrediction.label === label : null,
      });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * Admin adjudication resolving disagreements (or overriding review) on an annotation task.
 */
mlAdminRouter.post(
  '/annotations/tasks/:taskId/adjudicate',
  requireRole('ADMIN'),
  validateBody(adjudicateTaskSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const userId = req.auth!.userId;
      const { label, rationale } = req.body as z.infer<typeof adjudicateTaskSchema>;

      const task = await prisma.annotationTask.findFirst({
        where: { id: req.params.taskId, organizationId: orgId },
        include: {
          goldItems: {
            include: { goldSet: { select: { id: true, status: true } } },
          },
        },
      });
      if (!task) {
        return next(Errors.notFound('Annotation task not found'));
      }
      if (task.goldItems.some((gi) => gi.goldSet.status === 'FROZEN')) {
        return next(
          Errors.conflict('Task belongs to a FROZEN Gold Set and cannot be adjudicated'),
        );
      }

      const [adjudication, updatedTask] = await prisma.$transaction([
        prisma.adjudication.upsert({
          where: { taskId: task.id },
          create: {
            organizationId: orgId,
            taskId: task.id,
            adjudicatorId: userId,
            label,
            rationale: rationale ?? '',
          },
          update: {
            adjudicatorId: userId,
            label,
            rationale: rationale ?? '',
          },
        }),
        prisma.annotationTask.update({
          where: { id: task.id },
          data: {
            status: 'RESOLVED',
            finalLabel: label,
          },
        }),
      ]);

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        action: 'annotations.task_adjudicated',
        targetType: 'annotation_task',
        targetId: task.id,
        metadata: {
          adjudicationId: adjudication.id,
          label,
          rationale: rationale ?? '',
        },
        req,
      });

      res.json({ adjudication, task: updatedTask });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// Versioned Gold Sets (Creation, Inspection, Immutable Freezing)
// ============================================================================

/**
 * Creates a versioned DRAFT Gold Set from resolved GOLD_EVALUATION tasks,
 * snapshotting GoldSetItem rows and computing inter-annotator agreement metrics.
 */
mlAdminRouter.post(
  '/annotations/gold-sets',
  requireRole('ADMIN'),
  validateBody(createGoldSetSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const userId = req.auth!.userId;
      const { name, description, taskIds, requireDoubleReview } = req.body as z.infer<
        typeof createGoldSetSchema
      >;

      const tasks = await prisma.annotationTask.findMany({
        where: {
          organizationId: orgId,
          purpose: 'GOLD_EVALUATION',
          ...(taskIds && taskIds.length > 0 ? { id: { in: taskIds } } : {}),
          status: requireDoubleReview
            ? 'RESOLVED'
            : { in: ['RESOLVED', 'NEEDS_SECOND_REVIEW'] },
        },
        include: {
          labels: { orderBy: { createdAt: 'asc' } },
          adjudication: true,
        },
        orderBy: { id: 'asc' },
      });

      const snapshotItems: Array<{
        task: (typeof tasks)[number];
        label: SentimentLabel;
        labelBasis: 'AGREEMENT' | 'ADJUDICATION' | 'SINGLE_REVIEWER';
      }> = [];

      for (const task of tasks) {
        const latestByReviewer = getLatestLabelsByReviewer(task.labels);
        if (task.adjudication) {
          if (requireDoubleReview && latestByReviewer.size < 2) continue;
          snapshotItems.push({
            task,
            label: task.adjudication.label,
            labelBasis: 'ADJUDICATION',
          });
        } else if (latestByReviewer.size >= 2 && task.status === 'RESOLVED' && task.finalLabel) {
          snapshotItems.push({
            task,
            label: task.finalLabel,
            labelBasis: 'AGREEMENT',
          });
        } else if (!requireDoubleReview && latestByReviewer.size === 1) {
          const single = Array.from(latestByReviewer.values())[0]!;
          snapshotItems.push({
            task,
            label: single.label,
            labelBasis: 'SINGLE_REVIEWER',
          });
        }
      }

      if (snapshotItems.length === 0) {
        return next(
          Errors.badRequest(
            requireDoubleReview
              ? 'No double-reviewed resolved GOLD_EVALUATION tasks found to build a Gold Set.'
              : 'No labeled or resolved GOLD_EVALUATION tasks found to build a Gold Set.',
          ),
        );
      }

      const latestVersion = await prisma.goldSet.findFirst({
        where: { organizationId: orgId, name },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const nextVersion = (latestVersion?.version ?? 0) + 1;

      const agreement = computeGoldSetAgreement(
        snapshotItems.map((s) => ({
          id: s.task.id,
          labels: s.task.labels,
        })),
        ['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED'],
      );

      const labelDistribution: Record<string, number> = {
        POSITIVE: 0,
        NEGATIVE: 0,
        NEUTRAL: 0,
        MIXED: 0,
      };
      const basisDistribution: Record<string, number> = {
        AGREEMENT: 0,
        ADJUDICATION: 0,
        SINGLE_REVIEWER: 0,
      };
      const stratumDistribution: Record<string, number> = {};

      for (const s of snapshotItems) {
        labelDistribution[s.label] = (labelDistribution[s.label] ?? 0) + 1;
        basisDistribution[s.labelBasis] = (basisDistribution[s.labelBasis] ?? 0) + 1;
        stratumDistribution[s.task.stratumKey] = (stratumDistribution[s.task.stratumKey] ?? 0) + 1;
      }

      const samplingPlan = {
        itemCount: snapshotItems.length,
        requireDoubleReview,
        labelDistribution,
        basisDistribution,
        stratumCount: Object.keys(stratumDistribution).length,
        stratumDistribution,
        samplingBatchIds: Array.from(new Set(snapshotItems.map((s) => s.task.samplingBatchId))),
      };

      const goldSet = await prisma.$transaction(async (tx) => {
        const created = await tx.goldSet.create({
          data: {
            organizationId: orgId,
            name,
            version: nextVersion,
            status: 'DRAFT',
            description: description ?? '',
            samplingPlan: toJsonValue(samplingPlan),
            agreement: toJsonValue(agreement),
            createdBy: userId,
          },
        });

        await tx.goldSetItem.createMany({
          data: snapshotItems.map((s) => ({
            goldSetId: created.id,
            taskId: s.task.id,
            label: s.label,
            labelBasis: s.labelBasis,
            text: s.task.frozenText,
            target: s.task.frozenTarget,
            aspect: s.task.aspect,
            stratumKey: s.task.stratumKey,
          })),
        });

        return created;
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        action: 'gold_set.created',
        targetType: 'gold_set',
        targetId: goldSet.id,
        metadata: {
          name: goldSet.name,
          version: goldSet.version,
          itemCount: snapshotItems.length,
          requireDoubleReview,
          cohensKappa: agreement.cohensKappa,
          krippendorffsAlpha: agreement.krippendorffsAlpha,
        },
        req,
      });

      res.status(201).json({
        goldSet,
        itemCount: snapshotItems.length,
        agreement,
      });
    } catch (err) {
      next(err);
    }
  },
);

mlAdminRouter.get('/annotations/gold-sets', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const goldSets = await prisma.goldSet.findMany({
      where: { organizationId: orgId },
      include: {
        _count: { select: { items: true, evaluationRuns: true } },
        evaluationRuns: {
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            status: true,
            metrics: true,
            createdAt: true,
            modelVersion: {
              select: { id: true, name: true, version: true, kind: true, status: true },
            },
          },
        },
      },
      orderBy: [{ name: 'asc' }, { version: 'desc' }],
    });
    res.json({ goldSets });
  } catch (err) {
    next(err);
  }
});

mlAdminRouter.get(
  '/annotations/gold-sets/:goldSetId',
  requireRole('ANALYST'),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const goldSet = await prisma.goldSet.findFirst({
        where: { id: req.params.goldSetId, organizationId: orgId },
        include: {
          items: { orderBy: { taskId: 'asc' } },
          evaluationRuns: {
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              goldSetId: true,
              modelVersionId: true,
              status: true,
              coverage: true,
              metrics: true,
              createdBy: true,
              createdAt: true,
              modelVersion: {
                select: { id: true, name: true, version: true, kind: true, status: true, baseModel: true },
              },
            },
          },
        },
      });
      if (!goldSet) {
        return next(Errors.notFound('Gold Set not found'));
      }
      res.json({ goldSet });
    } catch (err) {
      next(err);
    }
  },
);

/**
 * Freezes a DRAFT Gold Set permanently, computing deterministic SHA-256 over sorted items
 * and storing finalized inter-annotator agreement metrics.
 */
mlAdminRouter.post(
  '/annotations/gold-sets/:goldSetId/freeze',
  requireRole('ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const userId = req.auth!.userId;

      const goldSet = await prisma.goldSet.findFirst({
        where: { id: req.params.goldSetId, organizationId: orgId },
        include: {
          items: {
            orderBy: { taskId: 'asc' },
            include: {
              task: {
                include: { labels: { orderBy: { createdAt: 'asc' } } },
              },
            },
          },
        },
      });
      if (!goldSet) {
        return next(Errors.notFound('Gold Set not found'));
      }
      if (goldSet.status === 'FROZEN') {
        return next(Errors.conflict('Gold Set is already frozen and immutable'));
      }
      if (goldSet.items.length === 0) {
        return next(Errors.badRequest('Cannot freeze an empty Gold Set'));
      }

      const canonicalPayload = goldSet.items.map((it) => ({
        taskId: it.taskId,
        label: it.label,
        labelBasis: it.labelBasis,
        text: it.text,
        target: it.target,
        aspect: it.aspect,
        stratumKey: it.stratumKey,
      }));
      const contentSha256 = sha256Hex(JSON.stringify(canonicalPayload));

      const agreement = computeGoldSetAgreement(
        goldSet.items.map((it) => ({
          id: it.taskId,
          labels: it.task.labels,
        })),
        ['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED'],
      );

      const frozen = await prisma.goldSet.update({
        where: { id: goldSet.id },
        data: {
          status: 'FROZEN',
          contentSha256,
          agreement: toJsonValue(agreement),
          frozenAt: new Date(),
          frozenBy: userId,
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        action: 'gold_set.frozen',
        targetType: 'gold_set',
        targetId: frozen.id,
        metadata: {
          name: frozen.name,
          version: frozen.version,
          itemCount: goldSet.items.length,
          contentSha256,
          cohensKappa: agreement.cohensKappa,
          krippendorffsAlpha: agreement.krippendorffsAlpha,
        },
        req,
      });

      res.json({ goldSet: frozen, agreement });
    } catch (err) {
      next(err);
    }
  },
);

// ============================================================================
// ML Model Registry, Independent Gold Set Evaluation & Promotion Gate
// ============================================================================

mlAdminRouter.get('/ml/models', requireRole('ANALYST'), async (_req, res, next) => {
  try {
    const [dbModels, serviceInfo] = await Promise.all([
      prisma.modelVersion.findMany({
        where: { task: 'SENTIMENT' },
        orderBy: { createdAt: 'desc' },
      }),
      mlClient.listModels().catch(() => null),
    ]);
    res.json({ models: dbModels, serviceInfo });
  } catch (err) {
    next(err);
  }
});

const evaluateModelBodySchema = z.object({
  goldSetId: z.string().uuid(),
  nBootstrap: z.number().int().min(100).max(5000).optional(),
  seed: z.number().int().optional(),
});

/**
 * Evaluates a registered sentiment ModelVersion against a FROZEN GoldSet via ml-service
 * WITHOUT mutating the currently active production model.
 */
mlAdminRouter.post(
  '/ml/models/:modelId/evaluate',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  validateBody(evaluateModelBodySchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const userId = req.auth!.userId;
      const { goldSetId, nBootstrap, seed } = req.body as z.infer<typeof evaluateModelBodySchema>;

      const targetModel = await prisma.modelVersion.findUnique({
        where: { id: req.params.modelId },
      });
      if (!targetModel || targetModel.task !== 'SENTIMENT') {
        return next(Errors.notFound('Sentiment model version not found'));
      }

      const goldSet = await prisma.goldSet.findFirst({
        where: { id: goldSetId, organizationId: orgId },
        include: { items: { orderBy: { id: 'asc' } } },
      });
      if (!goldSet) {
        return next(Errors.notFound('Gold Set not found'));
      }
      if (goldSet.status !== 'FROZEN') {
        return next(
          Errors.badRequest('Gold Set must be FROZEN before running model evaluation'),
        );
      }
      if (goldSet.items.length === 0) {
        return next(Errors.badRequest('Gold Set contains no items to evaluate'));
      }

      const evalItems: EvaluationItemInput[] = goldSet.items.map((it) => ({
        id: it.id,
        text: it.text,
        target_brand: it.target,
        aspect: it.aspect,
        true_label: it.label as CanonicalSentimentLabel,
        brand: it.target,
        stratum: it.stratumKey,
      }));

      const labelDistribution: Record<string, number> = {
        POSITIVE: 0,
        NEGATIVE: 0,
        NEUTRAL: 0,
        MIXED: 0,
      };
      for (const it of goldSet.items) {
        labelDistribution[it.label] = (labelDistribution[it.label] ?? 0) + 1;
      }

      // When evaluating a CUSTOM model, pair against the BASELINE model on the SAME frozen Gold Set
      let baselinePredictions: BaselinePredictionInput[] | undefined;
      let baselineEvaluationRun: { id: string; modelVersionId: string; metrics: Prisma.JsonValue } | null = null;

      if (targetModel.kind === 'CUSTOM') {
        const existingBaselineRun = await prisma.evaluationRun.findFirst({
          where: {
            goldSetId: goldSet.id,
            status: 'COMPLETED',
            modelVersion: { task: 'SENTIMENT', kind: 'BASELINE' },
          },
          orderBy: { createdAt: 'desc' },
        });

        if (existingBaselineRun && Array.isArray(existingBaselineRun.predictions)) {
          baselineEvaluationRun = existingBaselineRun;
          baselinePredictions = (
            existingBaselineRun.predictions as Array<{
              id: string;
              predicted_label: CanonicalSentimentLabel;
              probabilities?: Record<string, number>;
              confidence?: number;
            }>
          ).map((p) => ({
            id: p.id,
            predicted_label: p.predicted_label,
            probabilities: p.probabilities,
            confidence: p.confidence,
          }));
        } else {
          // Automatically evaluate the baseline model on the same frozen Gold Set (non-mutating)
          const baselineModel = await prisma.modelVersion.findFirst({
            where: { task: 'SENTIMENT', kind: 'BASELINE' },
            orderBy: { createdAt: 'desc' },
          });
          if (baselineModel) {
            const baseResult = await mlClient.evaluateModel({
              items: evalItems,
              model_name: baselineModel.name,
              model_version: baselineModel.version,
              model_kind: 'BASELINE',
              n_bootstrap: nBootstrap,
              seed,
            });
            const { predictions: basePreds, ...baseMetrics } = baseResult;
            baselineEvaluationRun = await prisma.evaluationRun.create({
              data: {
                goldSetId: goldSet.id,
                modelVersionId: baselineModel.id,
                status: 'COMPLETED',
                coverage: toJsonValue({
                  totalItems: goldSet.items.length,
                  evaluatedItems: baseResult.n_items,
                  goldSetVersion: goldSet.version,
                  goldSetSha256: goldSet.contentSha256,
                  labelDistribution,
                }),
                metrics: toJsonValue(baseMetrics),
                predictions: toJsonValue(basePreds),
                createdBy: userId,
              },
            });
            baselinePredictions = basePreds.map((p) => ({
              id: p.id,
              predicted_label: p.predicted_label,
              probabilities: p.probabilities,
              confidence: p.confidence,
            }));
          }
        }
      }

      const evalResult = await mlClient.evaluateModel({
        items: evalItems,
        model_name: targetModel.name,
        model_version: targetModel.version,
        model_kind: targetModel.kind,
        baseline_predictions: baselinePredictions,
        n_bootstrap: nBootstrap,
        seed,
      });

      const { predictions: evalPredictions, ...metricsWithoutPredictions } = evalResult;

      const evaluationRun = await prisma.evaluationRun.create({
        data: {
          goldSetId: goldSet.id,
          modelVersionId: targetModel.id,
          status: 'COMPLETED',
          coverage: toJsonValue({
            totalItems: goldSet.items.length,
            evaluatedItems: evalResult.n_items,
            goldSetVersion: goldSet.version,
            goldSetSha256: goldSet.contentSha256,
            labelDistribution,
            agreement: goldSet.agreement,
          }),
          metrics: toJsonValue(metricsWithoutPredictions),
          predictions: toJsonValue(evalPredictions),
          createdBy: userId,
        },
        include: {
          modelVersion: {
            select: { id: true, name: true, version: true, kind: true, status: true },
          },
          goldSet: {
            select: { id: true, name: true, version: true, status: true, contentSha256: true },
          },
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: userId,
        action: 'model.evaluated',
        targetType: 'evaluation_run',
        targetId: evaluationRun.id,
        metadata: {
          modelId: targetModel.id,
          modelName: targetModel.name,
          modelVersion: targetModel.version,
          goldSetId: goldSet.id,
          goldSetSha256: goldSet.contentSha256,
          accuracy: evalResult.accuracy,
          macroF1: evalResult.macro_f1,
          ece: evalResult.calibration.ece,
          brierScore: evalResult.calibration.brier_score,
          pairedBaselineComparison: evalResult.paired_baseline_comparison ?? null,
        },
        req,
      });

      res.status(201).json({
        evaluationRun,
        baselineEvaluationRun,
      });
    } catch (err) {
      next(err);
    }
  },
);

const listEvaluationsQuerySchema = z.object({
  goldSetId: z.string().uuid().optional(),
  modelVersionId: z.string().uuid().optional(),
  includePredictions: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

mlAdminRouter.get('/ml/evaluations', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const parsed = listEvaluationsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return next(Errors.badRequest('Invalid query parameters', parsed.error.flatten()));
    }
    const { goldSetId, modelVersionId, includePredictions, limit } = parsed.data;
    const orgId = req.org!.orgId;

    const evaluations = await prisma.evaluationRun.findMany({
      where: {
        goldSet: { organizationId: orgId },
        ...(goldSetId ? { goldSetId } : {}),
        ...(modelVersionId ? { modelVersionId } : {}),
      },
      select: {
        id: true,
        goldSetId: true,
        modelVersionId: true,
        status: true,
        coverage: true,
        metrics: true,
        ...(includePredictions ? { predictions: true } : {}),
        createdBy: true,
        createdAt: true,
        modelVersion: {
          select: { id: true, name: true, version: true, kind: true, status: true, baseModel: true },
        },
        goldSet: {
          select: {
            id: true,
            name: true,
            version: true,
            status: true,
            contentSha256: true,
            agreement: true,
            frozenAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    res.json({ evaluations });
  } catch (err) {
    next(err);
  }
});

const activateModelBodySchema = z.object({
  overrideJustification: z.string().max(500).optional(),
  goldSetId: z.string().uuid().optional(),
});

/**
 * Activates a registered sentiment ModelVersion.
 *
 * Promotion gate for CUSTOM models checks independent FROZEN Gold Set `EvaluationRun`s:
 * custom model's Gold Set Macro-F1 must exceed the baseline model's Gold Set Macro-F1 on
 * the SAME frozen Gold Set with paired bootstrap 95% CI lower bound > 0.
 * Never relies on LLM-assisted training splits; supports explicit `overrideJustification`
 * logged to `audit_events`.
 */
mlAdminRouter.post(
  '/ml/models/:modelId/activate',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  validateBody(activateModelBodySchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const target = await prisma.modelVersion.findUnique({
        where: { id: req.params.modelId },
      });
      if (!target || target.task !== 'SENTIMENT') {
        return next(Errors.notFound('Sentiment model version not found'));
      }

      const { overrideJustification, goldSetId } = req.body as z.infer<
        typeof activateModelBodySchema
      >;

      let goldSetGate: Record<string, unknown> | null = null;

      if (target.kind === 'CUSTOM') {
        const customRun = await prisma.evaluationRun.findFirst({
          where: {
            modelVersionId: target.id,
            status: 'COMPLETED',
            goldSet: {
              organizationId: orgId,
              status: 'FROZEN',
              ...(goldSetId ? { id: goldSetId } : {}),
            },
          },
          include: {
            goldSet: { select: { id: true, name: true, version: true, contentSha256: true } },
          },
          orderBy: { createdAt: 'desc' },
        });

        const baselineRun = customRun
          ? await prisma.evaluationRun.findFirst({
              where: {
                goldSetId: customRun.goldSetId,
                status: 'COMPLETED',
                modelVersion: { task: 'SENTIMENT', kind: 'BASELINE' },
              },
              orderBy: { createdAt: 'desc' },
            })
          : null;

        const customMetrics = (customRun?.metrics ?? null) as {
          macro_f1?: number;
          paired_baseline_comparison?: {
            custom_macro_f1?: number;
            baseline_macro_f1?: number;
            ci_diff_lower?: number;
            ci_diff_upper?: number;
            mean_diff?: number;
          } | null;
        } | null;
        const baselineMetrics = (baselineRun?.metrics ?? null) as {
          macro_f1?: number;
        } | null;

        const paired = customMetrics?.paired_baseline_comparison ?? null;
        const customMacroF1 =
          typeof paired?.custom_macro_f1 === 'number'
            ? paired.custom_macro_f1
            : customMetrics?.macro_f1;
        const baselineMacroF1 =
          typeof paired?.baseline_macro_f1 === 'number'
            ? paired.baseline_macro_f1
            : baselineMetrics?.macro_f1;
        const ciDiffLower = paired?.ci_diff_lower;

        const passesGate =
          Boolean(customRun) &&
          Boolean(baselineRun) &&
          typeof customMacroF1 === 'number' &&
          typeof baselineMacroF1 === 'number' &&
          customMacroF1 > baselineMacroF1 &&
          typeof ciDiffLower === 'number' &&
          ciDiffLower > 0;

        goldSetGate = {
          passed: passesGate,
          goldSetId: customRun?.goldSetId ?? goldSetId ?? null,
          goldSetSha256: customRun?.goldSet.contentSha256 ?? null,
          customEvaluationRunId: customRun?.id ?? null,
          baselineEvaluationRunId: baselineRun?.id ?? null,
          customMacroF1: customMacroF1 ?? null,
          baselineMacroF1: baselineMacroF1 ?? null,
          ciDiffLower: ciDiffLower ?? null,
          ciDiffUpper: paired?.ci_diff_upper ?? null,
          meanDiff: paired?.mean_diff ?? null,
        };

        if (!passesGate && !overrideJustification?.trim()) {
          return next(
            Errors.badRequest(
              'Custom model did not pass the independent frozen Gold Set promotion gate (requires custom Macro-F1 > baseline Macro-F1 on the same FROZEN Gold Set with paired bootstrap 95% CI lower bound > 0; LLM-assisted training splits are not sufficient). Evaluate both models on a frozen Gold Set or provide an explicit overrideJustification.',
              { goldSetGate },
            ),
          );
        }
      }

      await mlClient.activateModel(target.name, target.version);

      await prisma.$transaction([
        prisma.modelVersion.updateMany({
          where: { task: 'SENTIMENT', status: 'ACTIVE' },
          data: { status: 'RETIRED' },
        }),
        prisma.modelVersion.update({
          where: { id: target.id },
          data: {
            status: 'ACTIVE',
            activatedAt: new Date(),
            activatedBy: req.auth!.userId,
          },
        }),
      ]);

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'model.activated',
        targetType: 'model_version',
        targetId: target.id,
        metadata: {
          name: target.name,
          version: target.version,
          kind: target.kind,
          goldSetGate,
          overrideJustification: overrideJustification?.trim() || null,
        },
        req,
      });

      res.json({
        activated: { id: target.id, name: target.name, version: target.version },
        goldSetGate,
      });
    } catch (err) {
      next(err);
    }
  },
);
