import { Router } from 'express';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';
import { getRedis } from '../../lib/redis.js';
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../../lib/crypto.js';
import { Errors } from '../../lib/errors.js';
import {
  requireAuth,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from '../../middleware/auth.js';
import { requireCsrf } from '../../middleware/csrf.js';
import { authRateLimiter } from '../../middleware/rate-limit.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';

const COMMON_PASSWORDS = new Set([
  'password123',
  '1234567890',
  'qwerty12345',
  'letmein1234',
  'admin123456',
]);

function slugifyOrg(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const suffix = generateOpaqueToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6);
  return `${base || 'org'}-${suffix}`;
}

function setSessionCookie(res: import('express').Response, rawToken: string): void {
  const env = getEnv();
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE || env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

export const authRouter = Router();

authRouter.post(
  '/register',
  authRateLimiter,
  validateBody(registerSchema),
  async (req, res, next) => {
    try {
      const { name, email, password, organizationName } = req.body as {
        name: string;
        email: string;
        password: string;
        organizationName: string;
      };

      if (COMMON_PASSWORDS.has(password.toLowerCase())) {
        return next(Errors.badRequest('Password is too common; please choose a stronger password'));
      }

      const existing = await prisma.user.findUnique({ where: { email } });
      if (existing) {
        return next(Errors.conflict('An account with this email already exists'));
      }

      const passwordHash = await hashPassword(password);
      const rawToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawToken);
      const csrfSecret = generateOpaqueToken(24);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

      const result = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email, passwordHash, name, lastLoginAt: new Date() },
        });
        const org = await tx.organization.create({
          data: {
            name: organizationName,
            slug: slugifyOrg(organizationName),
            createdBy: user.id,
          },
        });
        await tx.organizationMember.create({
          data: {
            organizationId: org.id,
            userId: user.id,
            role: 'ADMIN',
          },
        });
        await tx.session.create({
          data: {
            userId: user.id,
            tokenHash,
            activeOrgId: org.id,
            csrfSecret,
            ip: req.ip ?? null,
            userAgent: req.header('user-agent')?.slice(0, 255) ?? null,
            expiresAt,
          },
        });
        return { user, org };
      });

      setSessionCookie(res, rawToken);
      await recordAuditEvent({
        organizationId: result.org.id,
        actorUserId: result.user.id,
        action: 'auth.registered',
        targetType: 'user',
        targetId: result.user.id,
        req,
      });

      const isPlatformAdmin = getEnv().PLATFORM_ADMIN_EMAILS.includes(result.user.email.toLowerCase());
      res.status(201).json({
        user: {
          id: result.user.id,
          email: result.user.email,
          name: result.user.name,
          isPlatformAdmin,
        },
        activeOrgId: result.org.id,
        organizations: [
          {
            id: result.org.id,
            name: result.org.name,
            slug: result.org.slug,
            role: 'ADMIN',
          },
        ],
        csrfToken: csrfSecret,
      });
    } catch (err) {
      next(err);
    }
  },
);

authRouter.post(
  '/login',
  authRateLimiter,
  validateBody(loginSchema),
  async (req, res, next) => {
    try {
      const { email, password } = req.body as { email: string; password: string };
      const user = await prisma.user.findUnique({
        where: { email },
        include: {
          memberships: {
            include: { organization: true },
            orderBy: { joinedAt: 'asc' },
          },
        },
      });

      if (!user) {
        return next(Errors.unauthorized('Invalid email or password'));
      }

      if (user.lockedUntil && user.lockedUntil > new Date()) {
        return next(Errors.tooManyRequests('Account temporarily locked due to failed logins'));
      }

      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        const failed = user.failedLoginCount + 1;
        const lockedUntil = failed >= 10 ? new Date(Date.now() + 15 * 60 * 1000) : null;
        await prisma.user.update({
          where: { id: user.id },
          data: { failedLoginCount: failed, lockedUntil },
        });
        await recordAuditEvent({
          actorUserId: user.id,
          action: 'auth.login_failed',
          targetType: 'user',
          targetId: user.id,
          metadata: { failedLoginCount: failed },
          req,
        });
        return next(Errors.unauthorized('Invalid email or password'));
      }

      const rawToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawToken);
      const csrfSecret = generateOpaqueToken(24);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
      const activeOrgId = user.memberships[0]?.organizationId ?? null;

      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id },
          data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
        }),
        prisma.session.create({
          data: {
            userId: user.id,
            tokenHash,
            activeOrgId,
            csrfSecret,
            ip: req.ip ?? null,
            userAgent: req.header('user-agent')?.slice(0, 255) ?? null,
            expiresAt,
          },
        }),
      ]);

      setSessionCookie(res, rawToken);
      await recordAuditEvent({
        organizationId: activeOrgId,
        actorUserId: user.id,
        action: 'auth.login_succeeded',
        targetType: 'user',
        targetId: user.id,
        req,
      });

      const isPlatformAdmin = getEnv().PLATFORM_ADMIN_EMAILS.includes(user.email.toLowerCase());
      res.json({
        user: { id: user.id, email: user.email, name: user.name, isPlatformAdmin },
        activeOrgId,
        organizations: user.memberships.map((m) => ({
          id: m.organization.id,
          name: m.organization.name,
          slug: m.organization.slug,
          role: m.role,
        })),
        csrfToken: csrfSecret,
      });
    } catch (err) {
      next(err);
    }
  },
);

authRouter.post('/logout', requireAuth, requireCsrf, async (req, res, next) => {
  try {
    await prisma.session.update({
      where: { id: req.auth!.sessionId },
      data: { revokedAt: new Date() },
    });
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const memberships = await prisma.organizationMember.findMany({
      where: { userId: req.auth!.userId },
      include: { organization: true },
      orderBy: { joinedAt: 'asc' },
    });
    const isPlatformAdmin = getEnv().PLATFORM_ADMIN_EMAILS.includes(req.auth!.email.toLowerCase());
    res.json({
      user: {
        id: req.auth!.userId,
        email: req.auth!.email,
        name: req.auth!.name,
        isPlatformAdmin,
      },
      activeOrgId: req.auth!.activeOrgId ?? memberships[0]?.organizationId ?? null,
      organizations: memberships.map((m) => ({
        id: m.organization.id,
        name: m.organization.name,
        slug: m.organization.slug,
        role: m.role,
      })),
      csrfToken: req.auth!.csrfSecret,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/csrf', requireAuth, (req, res) => {
  res.json({ csrfToken: req.auth!.csrfSecret });
});

const PASSWORD_RESET_TTL_SECONDS = 15 * 60;
const PASSWORD_RESET_KEY_PREFIX = 'geo:auth:pwreset:';

authRouter.post(
  '/forgot-password',
  authRateLimiter,
  validateBody(forgotPasswordSchema),
  async (req, res, next) => {
    try {
      const { email } = req.body as { email: string };
      const genericResponse = {
        message:
          'If an account exists for that email, a single-use password reset link (valid for 15 minutes) has been issued.',
      };

      const user = await prisma.user.findUnique({ where: { email } });
      if (!user) {
        return res.json(genericResponse);
      }

      const rawToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawToken);
      const redis = getRedis();
      await redis.set(
        `${PASSWORD_RESET_KEY_PREFIX}${tokenHash}`,
        JSON.stringify({ userId: user.id, email: user.email }),
        'EX',
        PASSWORD_RESET_TTL_SECONDS,
      );

      const env = getEnv();
      const origin = env.CORS_ORIGIN.split(',')[0]?.trim() || 'http://localhost:8080';
      const resetUrl = `${origin.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(rawToken)}`;

      // Log reset delivery details server-side for self-hosted / non-SMTP environments
      // (never returned in HTTP response to prevent account takeover or email enumeration)
      logger.info(
        {
          event: 'auth.password_reset_issued',
          userId: user.id,
          email: user.email,
          expiresInSeconds: PASSWORD_RESET_TTL_SECONDS,
          ...(env.NODE_ENV !== 'production' ? { resetUrl } : {}),
        },
        env.NODE_ENV !== 'production'
          ? `Password reset link issued for ${user.email}: ${resetUrl}`
          : `Password reset token stored in Redis for ${user.email} (configure SMTP delivery in production)`,
      );

      await recordAuditEvent({
        actorUserId: user.id,
        action: 'auth.password_reset_requested',
        targetType: 'user',
        targetId: user.id,
        req,
      });

      res.json(genericResponse);
    } catch (err) {
      next(err);
    }
  },
);

authRouter.post(
  '/reset-password',
  authRateLimiter,
  validateBody(resetPasswordSchema),
  async (req, res, next) => {
    try {
      const { token, password } = req.body as { token: string; password: string };

      if (COMMON_PASSWORDS.has(password.toLowerCase())) {
        return next(Errors.badRequest('Password is too common; please choose a stronger password'));
      }

      const tokenHash = sha256Hex(token);
      const redisKey = `${PASSWORD_RESET_KEY_PREFIX}${tokenHash}`;
      const redis = getRedis();
      const storedRaw = await redis.getdel(redisKey);

      if (!storedRaw) {
        return next(Errors.badRequest('Password reset link is invalid or has expired'));
      }

      const payload = JSON.parse(storedRaw) as { userId: string; email: string };
      const passwordHash = await hashPassword(password);

      await prisma.$transaction([
        prisma.user.update({
          where: { id: payload.userId },
          data: {
            passwordHash,
            failedLoginCount: 0,
            lockedUntil: null,
          },
        }),
        prisma.session.updateMany({
          where: { userId: payload.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
      ]);

      await recordAuditEvent({
        actorUserId: payload.userId,
        action: 'auth.password_reset_completed',
        targetType: 'user',
        targetId: payload.userId,
        req,
      });

      res.json({ message: 'Password updated successfully. You can now sign in with your new password.' });
    } catch (err) {
      next(err);
    }
  },
);
