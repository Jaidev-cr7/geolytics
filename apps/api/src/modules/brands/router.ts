import { Router } from 'express';
import {
  createAliasSchema,
  createBrandSchema,
  updateBrandSchema,
} from '@geolytics/shared';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { extractRegistrableDomain } from '../ml/client.js';

export const brandsRouter = Router({ mergeParams: true });

brandsRouter.get('/', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const brands = await prisma.brand.findMany({
      where: { organizationId: orgId, deletedAt: null },
      include: {
        aliases: { orderBy: { createdAt: 'asc' } },
        domains: true,
      },
      orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
    });
    res.json({ brands });
  } catch (err) {
    next(err);
  }
});

brandsRouter.post(
  '/',
  requireRole('ANALYST'),
  validateBody(createBrandSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const body = req.body as {
        kind: 'PRIMARY' | 'COMPETITOR';
        primaryBrandId?: string;
        name: string;
        websiteUrl: string;
        industry: string;
        description: string;
        targetCountries: string[];
        targetAudience: string;
      };

      if (body.kind === 'PRIMARY') {
        const existingPrimary = await prisma.brand.findFirst({
          where: { organizationId: orgId, kind: 'PRIMARY', deletedAt: null },
        });
        if (existingPrimary) {
          return next(Errors.conflict('Organization already has a primary brand'));
        }
      } else {
        const competitorCount = await prisma.brand.count({
          where: { organizationId: orgId, kind: 'COMPETITOR', deletedAt: null },
        });
        if (competitorCount >= 10) {
          return next(Errors.badRequest('Maximum of 10 active competitors per organization'));
        }
      }

      const { domain } = extractRegistrableDomain(body.websiteUrl);

      const brand = await prisma.$transaction(async (tx) => {
        const created = await tx.brand.create({
          data: {
            organizationId: orgId,
            kind: body.kind,
            primaryBrandId: body.primaryBrandId ?? null,
            name: body.name,
            websiteUrl: body.websiteUrl,
            industry: body.industry,
            description: body.description,
            targetCountries: body.targetCountries,
            targetAudience: body.targetAudience,
          },
        });
        await tx.brandDomain.upsert({
          where: { organizationId_domain: { organizationId: orgId, domain } },
          update: { brandId: created.id },
          create: {
            organizationId: orgId,
            brandId: created.id,
            domain,
            isPrimary: true,
          },
        });
        return tx.brand.findUniqueOrThrow({
          where: { id: created.id },
          include: { aliases: true, domains: true },
        });
      });

      res.status(201).json({ brand });
    } catch (err) {
      next(err);
    }
  },
);

brandsRouter.get('/:brandId', async (req, res, next) => {
  try {
    const brand = await prisma.brand.findFirst({
      where: {
        id: req.params.brandId,
        organizationId: req.org!.orgId,
        deletedAt: null,
      },
      include: { aliases: true, domains: true },
    });
    if (!brand) return next(Errors.notFound('Brand not found'));
    res.json({ brand });
  } catch (err) {
    next(err);
  }
});

brandsRouter.patch(
  '/:brandId',
  requireRole('ANALYST'),
  validateBody(updateBrandSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const existing = await prisma.brand.findFirst({
        where: { id: req.params.brandId, organizationId: orgId, deletedAt: null },
      });
      if (!existing) return next(Errors.notFound('Brand not found'));

      const body = req.body as Partial<{
        name: string;
        websiteUrl: string;
        industry: string;
        description: string;
        targetCountries: string[];
        targetAudience: string;
      }>;

      const updated = await prisma.$transaction(async (tx) => {
        const b = await tx.brand.update({
          where: { id: existing.id },
          data: body,
        });
        if (body.websiteUrl) {
          const { domain } = extractRegistrableDomain(body.websiteUrl);
          await tx.brandDomain.upsert({
            where: { organizationId_domain: { organizationId: orgId, domain } },
            update: { brandId: b.id },
            create: { organizationId: orgId, brandId: b.id, domain, isPrimary: true },
          });
        }
        return tx.brand.findUniqueOrThrow({
          where: { id: b.id },
          include: { aliases: true, domains: true },
        });
      });

      res.json({ brand: updated });
    } catch (err) {
      next(err);
    }
  },
);

brandsRouter.delete('/:brandId', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const existing = await prisma.brand.findFirst({
      where: { id: req.params.brandId, organizationId: orgId, deletedAt: null },
    });
    if (!existing) return next(Errors.notFound('Brand not found'));

    await prisma.brand.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    });

    await recordAuditEvent({
      organizationId: orgId,
      actorUserId: req.auth!.userId,
      action: 'brand.deleted',
      targetType: 'brand',
      targetId: existing.id,
      metadata: { name: existing.name, kind: existing.kind },
      req,
    });

    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

brandsRouter.post(
  '/:brandId/aliases',
  requireRole('ANALYST'),
  validateBody(createAliasSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const brand = await prisma.brand.findFirst({
        where: { id: req.params.brandId, organizationId: orgId, deletedAt: null },
      });
      if (!brand) return next(Errors.notFound('Brand not found'));

      const body = req.body as {
        alias: string;
        aliasType: 'NAME' | 'PRODUCT' | 'ABBREVIATION' | 'MISSPELLING';
        caseSensitive: boolean;
        isAmbiguous: boolean;
        contextKeywords: string[];
      };

      const conflict = await prisma.brandAlias.findFirst({
        where: {
          organizationId: orgId,
          brandId: { not: brand.id },
          alias: { equals: body.alias, mode: 'insensitive' },
        },
        include: { brand: { select: { name: true } } },
      });

      const alias = await prisma.brandAlias.create({
        data: {
          organizationId: orgId,
          brandId: brand.id,
          alias: body.alias,
          aliasType: body.aliasType,
          caseSensitive: body.caseSensitive,
          isAmbiguous: body.isAmbiguous,
          contextKeywords: body.contextKeywords,
        },
      });

      res.status(201).json({
        alias,
        warnings: conflict
          ? [`Alias "${body.alias}" is also registered on "${conflict.brand.name}"`]
          : [],
      });
    } catch (err) {
      next(err);
    }
  },
);

brandsRouter.delete('/:brandId/aliases/:aliasId', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const existing = await prisma.brandAlias.findFirst({
      where: {
        id: req.params.aliasId,
        brandId: req.params.brandId,
        organizationId: req.org!.orgId,
      },
    });
    if (!existing) return next(Errors.notFound('Alias not found'));
    await prisma.brandAlias.delete({ where: { id: existing.id } });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
