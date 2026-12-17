import type { NextFunction, Request, Response } from 'express';
import type { OrgRole } from '@geolytics/shared';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { Errors } from '../lib/errors.js';

const uuidSchema = z.string().uuid();

/**
 * Resolves `:orgId` membership for the authenticated user.
 * Non-members receive 404 (not 403) to avoid leaking organization existence.
 */
export async function requireOrgContext(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.auth) {
      return next(Errors.unauthorized());
    }
    const orgId = req.params.orgId;
    if (!orgId || !uuidSchema.safeParse(orgId).success) {
      return next(Errors.notFound('Organization not found'));
    }

    const membership = await prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId: orgId,
          userId: req.auth.userId,
        },
      },
    });

    if (!membership) {
      return next(Errors.notFound('Organization not found'));
    }

    req.org = {
      orgId,
      role: membership.role as OrgRole,
    };
    next();
  } catch (err) {
    next(err);
  }
}
