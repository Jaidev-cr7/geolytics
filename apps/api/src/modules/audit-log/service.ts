import type { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { prisma } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';

export interface AuditEventInput {
  organizationId?: string | null;
  actorUserId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  req?: Request;
}

/**
 * Append-only security & compliance audit event recorder.
 * Never logs credentials or secrets.
 */
export async function recordAuditEvent(input: AuditEventInput): Promise<void> {
  try {
    await prisma.auditEvent.create({
      data: {
        organizationId: input.organizationId ?? null,
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        metadata: (input.metadata ?? {}) as Prisma.InputJsonValue,
        ip: input.req?.ip ?? null,
        userAgent: input.req?.header('user-agent')?.slice(0, 255) ?? null,
      },
    });
  } catch (err) {
    logger.warn({ err, action: input.action }, 'Failed to persist audit event');
  }
}
