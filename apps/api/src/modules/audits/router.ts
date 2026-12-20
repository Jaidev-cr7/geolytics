import { Router } from 'express';
import {
  startAuditSchema,
  type AuditTargetKind,
  type RenderMode,
} from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { AppError, Errors } from '../../lib/errors.js';
import { getQueues } from '../../jobs/queues.js';
import { expensiveRateLimiter } from '../../middleware/rate-limit.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { compareSiteAudits } from './compare.js';

export const auditsRouter = Router({ mergeParams: true });

const AUDIT_DISCLAIMER =
  'Audit findings reflect content-quality and machine-readability best practices. They do not guarantee inclusion in AI-generated answers.';

auditsRouter.get('/', async (req, res, next) => {
  try {
    const audits = await prisma.siteAudit.findMany({
      where: { organizationId: req.org!.orgId },
      include: {
        brand: { select: { id: true, name: true, kind: true, websiteUrl: true } },
        _count: { select: { pages: true, findings: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    res.json({ audits });
  } catch (err) {
    next(err);
  }
});

auditsRouter.post(
  '/',
  requireRole('ANALYST'),
  expensiveRateLimiter,
  validateBody(startAuditSchema),
  async (req, res, next) => {
    try {
      const env = getEnv();
      const orgId = req.org!.orgId;
      const { brandId, maxPages, targetKind, renderMode, baselineAuditId } = req.body as {
        brandId: string;
        maxPages: number;
        targetKind: AuditTargetKind;
        renderMode: RenderMode;
        baselineAuditId?: string;
      };

      if (renderMode === 'JS_RENDERED' && !env.AUDIT_JS_RENDER_ENABLED) {
        return next(
          new AppError(
            400,
            'JS_RENDER_DISABLED',
            'JS_RENDERED audit mode is disabled on this server (set AUDIT_JS_RENDER_ENABLED=true to enable isolated Chromium rendering)',
          ),
        );
      }

      const brand = await prisma.brand.findFirst({
        where: { id: brandId, organizationId: orgId, deletedAt: null },
        include: { domains: true },
      });
      if (!brand) {
        return next(Errors.notFound('Brand not found'));
      }

      if (brand.domains.length === 0) {
        return next(
          Errors.badRequest('Brand has no registered allowed domains configured for auditing'),
        );
      }

      if (brand.kind === 'PRIMARY' && targetKind === 'COMPETITOR') {
        return next(
          Errors.badRequest(
            'Cannot run a COMPETITOR audit against a PRIMARY brand; use targetKind="OWN"',
          ),
        );
      }

      const effectiveTargetKind: AuditTargetKind =
        brand.kind === 'COMPETITOR' ? 'COMPETITOR' : 'OWN';

      const maxAllowedPages =
        effectiveTargetKind === 'COMPETITOR'
          ? env.CRAWLER_COMPETITOR_MAX_PAGES
          : env.CRAWLER_MAX_PAGES_DEFAULT;
      const effectiveMaxPages = Math.max(1, Math.min(maxPages, maxAllowedPages));

      if (baselineAuditId) {
        const baseline = await prisma.siteAudit.findFirst({
          where: { id: baselineAuditId, organizationId: orgId },
          select: { id: true },
        });
        if (!baseline) {
          return next(Errors.notFound('Baseline audit not found'));
        }
      }

      const activeAudit = await prisma.siteAudit.findFirst({
        where: { organizationId: orgId, status: { in: ['QUEUED', 'RUNNING'] } },
      });
      if (activeAudit) {
        return next(Errors.conflict('An audit is already in progress for this organization'));
      }

      const audit = await prisma.siteAudit.create({
        data: {
          organizationId: orgId,
          brandId: brand.id,
          rootUrl: brand.websiteUrl,
          status: 'QUEUED',
          maxPages: effectiveMaxPages,
          targetKind: effectiveTargetKind,
          renderMode,
          baselineAuditId: baselineAuditId ?? null,
        },
      });

      await getQueues().siteAudit.add(
        'audit.run',
        { orgId, auditId: audit.id },
        { jobId: `audit-${audit.id}`, attempts: 2 },
      );

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'audit.started',
        targetType: 'site_audit',
        targetId: audit.id,
        metadata: {
          rootUrl: brand.websiteUrl,
          maxPages: effectiveMaxPages,
          targetKind: effectiveTargetKind,
          renderMode,
          baselineAuditId: baselineAuditId ?? null,
        },
        req,
      });

      res.status(202).json({
        audit,
        disclaimer: AUDIT_DISCLAIMER,
      });
    } catch (err) {
      next(err);
    }
  },
);

auditsRouter.get('/:auditId/compare/:otherAuditId', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { auditId, otherAuditId } = req.params;

    const [baselineAudit, targetAudit] = await Promise.all([
      prisma.siteAudit.findFirst({
        where: { id: auditId, organizationId: orgId },
        include: {
          brand: { select: { id: true, name: true, kind: true, websiteUrl: true } },
          pages: { orderBy: { depth: 'asc' } },
          findings: {
            include: { auditPage: { select: { url: true } } },
            orderBy: { severity: 'asc' },
          },
        },
      }),
      prisma.siteAudit.findFirst({
        where: { id: otherAuditId, organizationId: orgId },
        include: {
          brand: { select: { id: true, name: true, kind: true, websiteUrl: true } },
          pages: { orderBy: { depth: 'asc' } },
          findings: {
            include: { auditPage: { select: { url: true } } },
            orderBy: { severity: 'asc' },
          },
        },
      }),
    ]);

    if (!baselineAudit || !targetAudit) {
      return next(Errors.notFound('One or both audits were not found in this organization'));
    }

    if (baselineAudit.status !== 'COMPLETED' || targetAudit.status !== 'COMPLETED') {
      return next(
        Errors.badRequest('Both audits must have status COMPLETED before comparing'),
      );
    }

    const comparison = compareSiteAudits(baselineAudit, targetAudit);
    res.json({
      comparison,
      disclaimer: AUDIT_DISCLAIMER,
    });
  } catch (err) {
    next(err);
  }
});

auditsRouter.get('/:auditId', async (req, res, next) => {
  try {
    const audit = await prisma.siteAudit.findFirst({
      where: { id: req.params.auditId, organizationId: req.org!.orgId },
      include: {
        brand: { select: { id: true, name: true, kind: true, websiteUrl: true } },
        pages: { orderBy: { depth: 'asc' } },
        findings: { orderBy: { severity: 'asc' } },
      },
    });
    if (!audit) return next(Errors.notFound('Audit not found'));
    res.json({
      audit,
      disclaimer: AUDIT_DISCLAIMER,
    });
  } catch (err) {
    next(err);
  }
});
