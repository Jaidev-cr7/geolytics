import type { NextFunction, Request, Response } from 'express';
import { timingSafeEqualStr } from '../lib/crypto.js';
import { Errors } from '../lib/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Enforces session-bound CSRF token validation on mutating authenticated requests.
 */
export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }
  if (!req.auth) {
    return next();
  }
  const headerToken = req.header('x-csrf-token');
  if (!headerToken || !timingSafeEqualStr(headerToken, req.auth.csrfSecret)) {
    return next(Errors.forbidden('Invalid or missing CSRF token'));
  }
  next();
}
