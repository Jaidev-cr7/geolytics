import { Router } from 'express';
import { startAuditSchema } from '@geolytics/shared';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { getQueues } from '../../jobs/queues.js';
import { expensiveRateLimiter } from '../../middleware/rate-limit.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';

export const auditsRouter = Router({ mergeParams: true });

auditsRouter.get('/', async (req, res, next) => {
  try {
    const audits = await prisma.siteAudit.findMany({
      where: { organizationId: req.org!.orgId },
      include: {
        brand: { select: { id: true, name: true, websiteUrl: true } },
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
      const orgId = req.org!.orgId;
      const { brandId, maxPages } = req.body as { brandId: string; maxPages: number };

      // P0 restricts website audits to the organization's registered PRIMARY brand domain
      const brand = await prisma.brand.findFirst({
        where: { id: brandId, organizationId: orgId, kind: 'PRIMARY', deletedAt: null },
        include: { domains: true },
      });
      if (!brand) {
        return next(
          Errors.notFound('Primary brand not found (competitor website auditing is deferred to P1)'),
        );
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
          maxPages,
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
        metadata: { rootUrl: brand.websiteUrl, maxPages },
        req,
      });

      res.status(202).json({
        audit,
        disclaimer:
          'Audit findings reflect content-quality and machine-readability best practices. They do not guarantee inclusion in AI-generated answers.',
      });
    } catch (err) {
      next(err);
    }
  },
);

auditsRouter.get('/:auditId', async (req, res, next) => {
  try {
    const audit = await prisma.siteAudit.findFirst({
      where: { id: req.params.auditId, organizationId: req.org!.orgId },
      include: {
        brand: { select: { id: true, name: true, websiteUrl: true } },
        pages: { orderBy: { depth: 'asc' } },
        findings: { orderBy: { severity: 'asc' } },
      },
    });
    if (!audit) return next(Errors.notFound('Audit not found'));
    res.json({
      audit,
      disclaimer:
        'Audit findings reflect content-quality and machine-readability best practices. They do not guarantee inclusion in AI-generated answers.',
    });
  } catch (err) {
    next(err);
  }
});
