import type { NextFunction, Request, Response } from 'express';
import type { OrgRole } from '@geolytics/shared';
import { getEnv } from '../config/env.js';
import { Errors } from '../lib/errors.js';

const ROLE_WEIGHT: Record<OrgRole, number> = {
  VIEWER: 1,
  ANALYST: 2,
  ADMIN: 3,
};

export function hasRole(actual: OrgRole, required: OrgRole): boolean {
  return ROLE_WEIGHT[actual] >= ROLE_WEIGHT[required];
}

/**
 * Enforces minimum organization role on a route.
 */
export function requireRole(minRole: OrgRole) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.org) {
      return next(Errors.notFound('Organization context missing'));
    }
    if (!hasRole(req.org.role, minRole)) {
      return next(Errors.forbidden(`Requires ${minRole} role`));
    }
    next();
  };
}

/**
 * Enforces platform administrator privileges (env-configured allow-list).
 */
export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    return next(Errors.unauthorized());
  }
  const admins = getEnv().PLATFORM_ADMIN_EMAILS;
  if (!admins.includes(req.auth.email.toLowerCase())) {
    return next(Errors.forbidden('Requires platform administrator privileges'));
  }
  next();
}
