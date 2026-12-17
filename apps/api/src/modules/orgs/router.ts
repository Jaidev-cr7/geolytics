import { Router } from 'express';
import { createOrgSchema, updateMemberRoleSchema } from '@geolytics/shared';
import { prisma } from '../../lib/db.js';
import { generateOpaqueToken } from '../../lib/crypto.js';
import { Errors } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireCsrf } from '../../middleware/csrf.js';
import { requireOrgContext } from '../../middleware/org-context.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';

export const orgsRouter = Router();

orgsRouter.use(requireAuth, requireCsrf);

orgsRouter.get('/', async (req, res, next) => {
  try {
    const memberships = await prisma.organizationMember.findMany({
      where: { userId: req.auth!.userId },
      include: { organization: true },
      orderBy: { joinedAt: 'asc' },
    });
    res.json({
      organizations: memberships.map((m) => ({
        id: m.organization.id,
        name: m.organization.name,
        slug: m.organization.slug,
        role: m.role,
        settings: m.organization.settings,
      })),
    });
  } catch (err) {
    next(err);
  }
});

orgsRouter.post('/', validateBody(createOrgSchema), async (req, res, next) => {
  try {
    const { name } = req.body as { name: string };
    const slug = `${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'org'}-${generateOpaqueToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6)}`;

    const org = await prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({
        data: { name, slug, createdBy: req.auth!.userId },
      });
      await tx.organizationMember.create({
        data: {
          organizationId: created.id,
          userId: req.auth!.userId,
          role: 'ADMIN',
        },
      });
      return created;
    });

    res.status(201).json({ organization: { ...org, role: 'ADMIN' } });
  } catch (err) {
    next(err);
  }
});

orgsRouter.get('/:orgId', requireOrgContext, async (req, res, next) => {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: req.org!.orgId },
    });
    if (!org) return next(Errors.notFound('Organization not found'));
    res.json({ organization: { ...org, role: req.org!.role } });
  } catch (err) {
    next(err);
  }
});

orgsRouter.get(
  '/:orgId/members',
  requireOrgContext,
  requireRole('ADMIN'),
  async (req, res, next) => {
    try {
      const members = await prisma.organizationMember.findMany({
        where: { organizationId: req.org!.orgId },
        include: { user: { select: { id: true, name: true, email: true, lastLoginAt: true } } },
        orderBy: { joinedAt: 'asc' },
      });
      res.json({
        members: members.map((m) => ({
          id: m.id,
          role: m.role,
          joinedAt: m.joinedAt,
          user: m.user,
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

orgsRouter.patch(
  '/:orgId/members/:memberId',
  requireOrgContext,
  requireRole('ADMIN'),
  validateBody(updateMemberRoleSchema),
  async (req, res, next) => {
    try {
      const { memberId } = req.params;
      const { role } = req.body as { role: 'ADMIN' | 'ANALYST' | 'VIEWER' };

      const target = await prisma.organizationMember.findFirst({
        where: { id: memberId, organizationId: req.org!.orgId },
      });
      if (!target) return next(Errors.notFound('Member not found'));

      if (target.role === 'ADMIN' && role !== 'ADMIN') {
        const adminCount = await prisma.organizationMember.count({
          where: { organizationId: req.org!.orgId, role: 'ADMIN' },
        });
        if (adminCount <= 1) {
          return next(Errors.badRequest('Cannot demote the last organization administrator'));
        }
      }

      const updated = await prisma.organizationMember.update({
        where: { id: target.id },
        data: { role },
      });

      await recordAuditEvent({
        organizationId: req.org!.orgId,
        actorUserId: req.auth!.userId,
        action: 'member.role_changed',
        targetType: 'organization_member',
        targetId: target.id,
        metadata: { fromRole: target.role, toRole: role },
        req,
      });

      res.json({ member: updated });
    } catch (err) {
      next(err);
    }
  },
);

orgsRouter.get(
  '/:orgId/audit-events',
  requireOrgContext,
  requireRole('ADMIN'),
  async (req, res, next) => {
    try {
      const events = await prisma.auditEvent.findMany({
        where: { organizationId: req.org!.orgId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({ events });
    } catch (err) {
      next(err);
    }
  },
);
