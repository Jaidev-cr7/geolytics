import { Router } from 'express';
import { annotationExportSchema } from '@geolytics/shared';
import { z } from 'zod';
import { prisma } from '../../lib/db.js';
import { sha256Hex } from '../../lib/crypto.js';
import { Errors } from '../../lib/errors.js';
import { requirePlatformAdmin, requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { mlClient } from '../ml/client.js';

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

/**
 * Exports real brand-mention sentences as a CSV matching `annotation_template.csv`
 * with an empty `label` column for manual annotation and Colab fine-tuning.
 * Stratifies across brands and oversamples uncertain baseline predictions.
 */
mlAdminRouter.post(
  '/annotations/export',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  validateBody(annotationExportSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const { targetCount, includeSearchSnippets } = req.body as {
        targetCount: number;
        includeSearchSnippets: boolean;
      };

      const previousExports = await prisma.annotationExport.findMany({
        where: { organizationId: orgId },
        select: { mentionIds: true },
      });
      const alreadyExported = new Set<string>();
      for (const ex of previousExports) {
        for (const id of ex.mentionIds) alreadyExported.add(id);
      }

      const mentions = await prisma.brandMention.findMany({
        where: {
          organizationId: orgId,
          isAccepted: true,
          ...(includeSearchSnippets ? {} : { sourceType: 'AI_RESPONSE' }),
        },
        include: {
          brand: { select: { name: true } },
          aiResponse: { select: { id: true, promptId: true, servedModel: true } },
          searchResult: { select: { id: true, searchRun: { select: { promptId: true } } } },
          predictions: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        take: targetCount * 3,
      });

      // Filter previously exported, then prioritize uncertain predictions (< 0.6) & stratify by brand
      const fresh = mentions.filter((m) => !alreadyExported.has(m.id));
      fresh.sort((a, b) => {
        const ca = a.predictions[0]?.confidence ?? 0.5;
        const cb = b.predictions[0]?.confidence ?? 0.5;
        return ca - cb;
      });

      const brandCap = Math.max(5, Math.ceil(targetCount * 0.35));
      const brandCounts = new Map<string, number>();
      const selected: typeof fresh = [];

      for (const m of fresh) {
        if (selected.length >= targetCount) break;
        const bc = brandCounts.get(m.brandId) ?? 0;
        if (bc >= brandCap && fresh.length > targetCount) continue;
        brandCounts.set(m.brandId, bc + 1);
        selected.push(m);
      }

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
        'annotator',
        'confidence',
        'notes',
      ].join(',');

      const rows = selected.map((m) => {
        const pred = m.predictions[0];
        const responseId = m.aiResponseId ?? m.searchResultId ?? '';
        const provider = m.sourceType === 'AI_RESPONSE' ? 'openrouter' : 'tavily';
        const promptId = m.aiResponse?.promptId ?? m.searchResult?.searchRun.promptId ?? '';
        const model = m.aiResponse?.servedModel ?? 'tavily';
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
          sampleCount: selected.length,
          strategy: { targetCount, includeSearchSnippets, uncertaintyOversampling: true },
          fileSha256,
          mentionIds: selected.map((m) => m.id),
        },
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'annotations.exported',
        targetType: 'annotation_export',
        targetId: exportRecord.id,
        metadata: { sampleCount: selected.length, fileSha256 },
        req,
      });

      res.json({
        exportRecord,
        csv,
      });
    } catch (err) {
      next(err);
    }
  },
);

mlAdminRouter.get('/annotations/exports', requireRole('ADMIN'), requirePlatformAdmin, async (req, res, next) => {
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

mlAdminRouter.get('/ml/models', requireRole('ADMIN'), requirePlatformAdmin, async (_req, res, next) => {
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

mlAdminRouter.post(
  '/ml/models/:modelId/activate',
  requireRole('ADMIN'),
  requirePlatformAdmin,
  validateBody(z.object({ overrideJustification: z.string().max(500).optional() })),
  async (req, res, next) => {
    try {
      const target = await prisma.modelVersion.findUnique({
        where: { id: req.params.modelId },
      });
      if (!target || target.task !== 'SENTIMENT') {
        return next(Errors.notFound('Sentiment model version not found'));
      }

      const overrideJustification = (req.body as { overrideJustification?: string }).overrideJustification;

      // Promotion gate for custom models: must beat baseline macro-F1 unless explicit justification given
      if (target.kind === 'CUSTOM') {
        const cmp = target.baselineComparison as
          | { custom_macro_f1?: number; baseline_macro_f1?: number; ci_diff_lower?: number }
          | null;
        const passesGate =
          cmp &&
          typeof cmp.custom_macro_f1 === 'number' &&
          typeof cmp.baseline_macro_f1 === 'number' &&
          cmp.custom_macro_f1 > cmp.baseline_macro_f1 &&
          (cmp.ci_diff_lower === undefined || cmp.ci_diff_lower > 0);

        if (!passesGate && !overrideJustification?.trim()) {
          return next(
            Errors.badRequest(
              'Custom model did not pass the promotion gate (custom macro-F1 must exceed baseline on the same held-out test split). Provide an overrideJustification to force activation.',
              { baselineComparison: cmp },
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
        organizationId: req.org!.orgId,
        actorUserId: req.auth!.userId,
        action: 'model.activated',
        targetType: 'model_version',
        targetId: target.id,
        metadata: {
          name: target.name,
          version: target.version,
          kind: target.kind,
          overrideJustification: overrideJustification ?? null,
        },
        req,
      });

      res.json({ activated: { id: target.id, name: target.name, version: target.version } });
    } catch (err) {
      next(err);
    }
  },
);
