import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/**
 * Serializes a validated numeric vector into pgvector literal format `[v1,v2,...]`.
 * Rejects non-finite values to prevent malformed SQL literals.
 */
export function formatPgVector(vector: readonly number[], expectedDim = 384): string {
  if (vector.length !== expectedDim) {
    throw new Error(`Expected ${expectedDim}-d vector, got ${vector.length}`);
  }
  const parts: string[] = new Array(vector.length);
  for (let i = 0; i < vector.length; i += 1) {
    const val = vector[i]!;
    if (!Number.isFinite(val)) {
      throw new Error(`Vector contains non-finite value at index ${i}`);
    }
    parts[i] = val.toFixed(6);
  }
  return `[${parts.join(',')}]`;
}

/**
 * Parameterised raw SQL helper to upsert a prompt embedding into pgvector.
 */
export async function upsertPromptEmbedding(params: {
  promptId: string;
  organizationId: string;
  modelName: string;
  textHash: string;
  embedding: readonly number[];
}): Promise<void> {
  const vecLiteral = formatPgVector(params.embedding, 384);
  await prisma.$executeRaw`
    INSERT INTO prompt_embeddings (prompt_id, organization_id, model_name, text_hash, embedding, updated_at)
    VALUES (
      ${params.promptId}::uuid,
      ${params.organizationId}::uuid,
      ${params.modelName},
      ${params.textHash},
      ${vecLiteral}::vector,
      NOW()
    )
    ON CONFLICT (prompt_id) DO UPDATE SET
      model_name = EXCLUDED.model_name,
      text_hash = EXCLUDED.text_hash,
      embedding = EXCLUDED.embedding,
      updated_at = NOW()
  `;
}

export interface SimilarPromptRow {
  promptId: string;
  text: string;
  similarity: number;
}

/**
 * Parameterised raw SQL cosine similarity search scoped to an organization.
 */
export async function findSimilarPrompts(params: {
  organizationId: string;
  embedding: readonly number[];
  excludePromptId?: string;
  minSimilarity?: number;
  limit?: number;
}): Promise<SimilarPromptRow[]> {
  const vecLiteral = formatPgVector(params.embedding, 384);
  const minSim = params.minSimilarity ?? 0.6;
  const limit = Math.min(Math.max(params.limit ?? 5, 1), 25);

  if (params.excludePromptId) {
    return prisma.$queryRaw<SimilarPromptRow[]>`
      SELECT
        p.id::text AS "promptId",
        p.text AS "text",
        (1 - (pe.embedding <=> ${vecLiteral}::vector))::double precision AS "similarity"
      FROM prompt_embeddings pe
      INNER JOIN prompts p ON p.id = pe.prompt_id
      WHERE pe.organization_id = ${params.organizationId}::uuid
        AND p.deleted_at IS NULL
        AND p.id <> ${params.excludePromptId}::uuid
        AND (1 - (pe.embedding <=> ${vecLiteral}::vector)) >= ${minSim}
      ORDER BY pe.embedding <=> ${vecLiteral}::vector ASC
      LIMIT ${limit}
    `;
  }

  return prisma.$queryRaw<SimilarPromptRow[]>`
    SELECT
      p.id::text AS "promptId",
      p.text AS "text",
      (1 - (pe.embedding <=> ${vecLiteral}::vector))::double precision AS "similarity"
    FROM prompt_embeddings pe
    INNER JOIN prompts p ON p.id = pe.prompt_id
    WHERE pe.organization_id = ${params.organizationId}::uuid
      AND p.deleted_at IS NULL
      AND (1 - (pe.embedding <=> ${vecLiteral}::vector)) >= ${minSim}
    ORDER BY pe.embedding <=> ${vecLiteral}::vector ASC
    LIMIT ${limit}
  `;
}
