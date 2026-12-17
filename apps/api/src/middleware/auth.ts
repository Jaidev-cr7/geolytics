import type { NextFunction, Request, Response } from 'express';
import type { OrgRole } from '@geolytics/shared';
import { prisma } from '../lib/db.js';
import { sha256Hex } from '../lib/crypto.js';
import { Errors } from '../lib/errors.js';

export const SESSION_COOKIE_NAME = 'geo_sid';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days sliding

export interface AuthContext {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  csrfSecret: string;
  activeOrgId: string | null;
}

export interface OrgContext {
  orgId: string;
  role: OrgRole;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      org?: OrgContext;
      requestId?: string;
    }
  }
}

/**
 * Resolves the HTTP-only opaque session cookie against server-side sessions.
 */
export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 20) {
      return next(Errors.unauthorized());
    }

    const tokenHash = sha256Hex(rawToken);
    const session = await prisma.session.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!session || session.revokedAt || session.expiresAt <= new Date()) {
      return next(Errors.unauthorized('Session expired or invalid'));
    }

    req.auth = {
      sessionId: session.id,
      userId: session.user.id,
      email: session.user.email,
      name: session.user.name,
      csrfSecret: session.csrfSecret,
      activeOrgId: session.activeOrgId,
    };

    // Sliding expiration refresh if more than 1 day elapsed
    const refreshThreshold = new Date(Date.now() + SESSION_TTL_MS - 24 * 60 * 60 * 1000);
    if (session.expiresAt < refreshThreshold) {
      void prisma.session
        .update({
          where: { id: session.id },
          data: { expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
        })
        .catch(() => {});
    }

    next();
  } catch (err) {
    next(err);
  }
}
