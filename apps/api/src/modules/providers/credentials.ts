import type { ByokProvider } from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { prisma } from '../../lib/db.js';
import { logger } from '../../lib/logger.js';

export interface ResolvedCredential {
  apiKey: string | null;
  source: 'byok' | 'platform' | 'none';
  last4?: string;
}

/**
 * Resolves the effective API key for an organization and provider.
 * Prefers an organization's AES-256-GCM encrypted BYOK key when present,
 * otherwise falls back to the platform environment credential.
 */
export async function resolveProviderCredential(
  organizationId: string,
  provider: ByokProvider | 'SEARXNG',
): Promise<ResolvedCredential> {
  if (provider === 'SEARXNG') {
    return { apiKey: null, source: 'platform' };
  }
  const env = getEnv();
  if (env.PROVIDER_MODE === 'fixture') {
    return { apiKey: null, source: 'none' };
  }

  try {
    const byok = await prisma.organizationApiKey.findUnique({
      where: {
        organizationId_provider: {
          organizationId,
          provider,
        },
      },
    });

    if (byok) {
      const apiKey = decryptSecret(
        { ciphertext: byok.ciphertext, iv: byok.iv, authTag: byok.authTag },
        env.MASTER_ENCRYPTION_KEY,
      );
      // Best-effort last-used timestamp update
      void prisma.organizationApiKey
        .update({ where: { id: byok.id }, data: { lastUsedAt: new Date() } })
        .catch(() => {});
      return { apiKey, source: 'byok', last4: byok.last4 };
    }
  } catch (err) {
    logger.error({ err, organizationId, provider }, 'Failed to decrypt organization BYOK credential');
    throw err;
  }

  const platformKey =
    provider === 'GEMINI'
      ? env.GEMINI_API_KEY
      : provider === 'OPENROUTER'
        ? env.OPENROUTER_API_KEY
        : env.TAVILY_API_KEY;

  if (platformKey && platformKey.trim()) {
    return { apiKey: platformKey.trim(), source: 'platform', last4: platformKey.trim().slice(-4) };
  }

  return { apiKey: null, source: 'none' };
}

/**
 * Encrypts and stores (or rotates) a BYOK API key for an organization.
 * Only `last4` metadata is returned; plaintext is never persisted or logged.
 */
export async function upsertOrganizationApiKey(params: {
  organizationId: string;
  provider: ByokProvider;
  apiKey: string;
  actorUserId: string;
}) {
  const env = getEnv();
  const trimmed = params.apiKey.trim();
  const encrypted = encryptSecret(trimmed, env.MASTER_ENCRYPTION_KEY);
  const last4 = trimmed.slice(-4);

  const existing = await prisma.organizationApiKey.findUnique({
    where: {
      organizationId_provider: {
        organizationId: params.organizationId,
        provider: params.provider,
      },
    },
    select: { keyVersion: true },
  });

  const saved = await prisma.organizationApiKey.upsert({
    where: {
      organizationId_provider: {
        organizationId: params.organizationId,
        provider: params.provider,
      },
    },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      last4,
      keyVersion: (existing?.keyVersion ?? 0) + 1,
      createdBy: params.actorUserId,
    },
    create: {
      organizationId: params.organizationId,
      provider: params.provider,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      last4,
      keyVersion: 1,
      createdBy: params.actorUserId,
    },
    select: {
      id: true,
      provider: true,
      last4: true,
      keyVersion: true,
      lastUsedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  return saved;
}

export async function listOrganizationApiKeys(organizationId: string) {
  return prisma.organizationApiKey.findMany({
    where: { organizationId },
    select: {
      id: true,
      provider: true,
      last4: true,
      keyVersion: true,
      lastUsedAt: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { provider: 'asc' },
  });
}

export async function deleteOrganizationApiKey(organizationId: string, provider: ByokProvider) {
  await prisma.organizationApiKey.deleteMany({
    where: { organizationId, provider },
  });
}
