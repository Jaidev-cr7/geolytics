import { UnrecoverableError, type Job } from 'bullmq';
import { getEnv } from '../config/env.js';
import { sha256Hex } from '../lib/crypto.js';
import { prisma } from '../lib/db.js';
import { ProviderError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import {
  classifyAnswerFormat,
  classifySourceCategory,
  extractModelStatedUrls,
  normalizeAnswerText,
  normalizeWebUrl,
} from '../modules/analysis/classifiers.js';
import { crawlSiteBasic } from '../modules/audits/auditor.js';
import { extractRegistrableDomain, mlClient } from '../modules/ml/client.js';
import { recomputePromptGapOpportunities } from '../modules/opportunities/router.js';
import {
  budgetManager,
  circuitBreaker,
  getLlmProvider,
  getSearchProvider,
  normalizeProviderName,
} from '../modules/providers/budget.js';
import { resolveProviderCredential } from '../modules/providers/credentials.js';
import { BENCHMARK_SYSTEM_PROMPT } from '../modules/providers/types.js';
import { getQueues } from './queues.js';

/**
 * Executes a single LLM benchmark run (Google Gemini/Gemma or OpenRouter) with
 * DB-first idempotency, distributed circuit breaker protection, atomic budget
 * reservation/commit/refund, BYOK support, and accurate usage accounting.
 * Benchmark repetitions are strictly uncached.
 */
export async function processLlmExecute(
  job: Job<{ orgId: string; batchId: string; providerRunId: string }>,
): Promise<void> {
  const { orgId, batchId, providerRunId } = job.data;
  const env = getEnv();

  // Idempotent claim: skip if already SUCCEEDED, CANCELLED, or terminal
  const claim = await prisma.providerRun.updateMany({
    where: {
      id: providerRunId,
      organizationId: orgId,
      status: { in: ['PENDING', 'RUNNING'] },
    },
    data: {
      status: 'RUNNING',
      attemptCount: { increment: 1 },
      startedAt: new Date(),
    },
  });
  if (claim.count === 0) return;

  await prisma.runBatch.updateMany({
    where: { id: batchId, status: 'QUEUED' },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const run = await prisma.providerRun.findUniqueOrThrow({
    where: { id: providerRunId },
    include: { llmModel: true, runBatch: true },
  });

  const providerKey = (run.providerKey || run.llmModel.provider || env.DEFAULT_LLM_PROVIDER)
    .trim()
    .toLowerCase();
  const providerEnum = normalizeProviderName(providerKey);

  // 1. Check DistributedCircuitBreaker FIRST — if open, skip cleanly without throwing,
  //    consuming retry attempts, or consuming budget.
  if (await circuitBreaker.isOpen(providerKey, run.llmModel.modelIdentifier)) {
    await prisma.providerRun.update({
      where: { id: run.id },
      data: {
        status: 'SKIPPED_PROVIDER_UNAVAILABLE',
        errorKind: 'CIRCUIT_OPEN',
        errorMessage: `Circuit breaker open for ${providerKey}:${run.llmModel.modelIdentifier}`,
        finishedAt: new Date(),
      },
    });
    return;
  }

  // 2. Resolve BYOK or platform credential
  let cred: Awaited<ReturnType<typeof resolveProviderCredential>>;
  try {
    cred = await resolveProviderCredential(orgId, providerEnum);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to resolve provider credential';
    await prisma.providerRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        errorKind: 'AUTH_FAILED',
        errorMessage: msg.slice(0, 500),
        finishedAt: new Date(),
      },
    });
    throw new UnrecoverableError(msg);
  }

  const credentialSource = cred.source === 'byok' ? 'byok' : 'platform';
  const batchCfg = (run.runBatch.config ?? {}) as {
    temperature?: number;
    maxTokens?: number;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'default';
    seed?: number | null;
    useGrounding?: boolean;
  };
  const reqParams = (run.requestParams ?? {}) as {
    temperature?: number;
    maxTokens?: number;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'default';
    seed?: number | null;
    useGrounding?: boolean;
  };

  const temperature = reqParams.temperature ?? batchCfg.temperature ?? 0.7;
  const maxTokens = reqParams.maxTokens ?? batchCfg.maxTokens ?? env.DEFAULT_BENCHMARK_MAX_TOKENS;
  const thinkingLevel = reqParams.thinkingLevel ?? batchCfg.thinkingLevel ?? env.GEMINI_THINKING_LEVEL;
  const seed = reqParams.seed ?? batchCfg.seed ?? undefined;
  const useGrounding = Boolean(
    (reqParams.useGrounding ?? batchCfg.useGrounding ?? false) && providerEnum === 'GEMINI',
  );

  // 3. Reserve budget atomically BEFORE making any upstream call
  const benchmarkRes = await budgetManager.reserveBudget({
    orgId,
    provider: providerEnum,
    operation: 'benchmark',
    units: 1,
    credentialSource: cred.source,
  });

  if (!benchmarkRes.reserved) {
    await prisma.providerRun.update({
      where: { id: run.id },
      data: {
        status: 'SKIPPED_BUDGET',
        errorKind: 'QUOTA_EXHAUSTED',
        errorMessage:
          benchmarkRes.reason ?? `Daily ${providerEnum} benchmark budget exhausted`,
        finishedAt: new Date(),
      },
    });
    return;
  }

  let groundingReservationId: string | null = null;
  if (useGrounding) {
    const groundingRes = await budgetManager.reserveBudget({
      orgId,
      provider: 'GEMINI',
      operation: 'grounding',
      units: 1,
      credentialSource: cred.source,
    });
    if (!groundingRes.reserved) {
      await budgetManager.refundReservation(benchmarkRes.reservationId);
      await prisma.providerRun.update({
        where: { id: run.id },
        data: {
          status: 'SKIPPED_BUDGET',
          errorKind: 'QUOTA_EXHAUSTED',
          errorMessage:
            groundingRes.reason ?? 'Daily Gemini grounding budget exhausted',
          finishedAt: new Date(),
        },
      });
      return;
    }
    groundingReservationId = groundingRes.reservationId;
  }

  const provider = getLlmProvider(providerKey);
  let upstreamCalled = false;
  const callStarted = Date.now();

  try {
    // Check missing credential BEFORE invoking upstream so budget is refunded cleanly
    if (env.PROVIDER_MODE === 'live' && !cred.apiKey) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: `${providerEnum} API key is not configured (neither organization BYOK nor platform key)`,
        retryable: false,
      });
    }

    upstreamCalled = true;
    const result = await provider.generate({
      model: run.llmModel.modelIdentifier,
      messages: [
        { role: 'system', content: BENCHMARK_SYSTEM_PROMPT },
        { role: 'user', content: run.finalPromptText },
      ],
      temperature,
      maxTokens,
      thinkingLevel,
      ...(seed !== null && seed !== undefined ? { seed } : {}),
      country: run.country ?? undefined,
      language: run.language ?? undefined,
      useGrounding,
      apiKey: cred.apiKey ?? undefined,
      credentialSource,
    });

    await Promise.all([
      budgetManager.commitReservation(benchmarkRes.reservationId),
      budgetManager.commitReservation(groundingReservationId),
      circuitBreaker.recordSuccess(providerKey, run.llmModel.modelIdentifier),
    ]);

    const textPlain = normalizeAnswerText(result.text);

    const response = await prisma.$transaction(async (tx) => {
      const resp = await tx.aiResponse.upsert({
        where: { providerRunId: run.id },
        update: {
          provider: result.provider,
          apiVersion: result.apiVersion,
          requestedModel: result.requestedModel,
          servedModel: result.servedModel,
          modelRouting: result.modelRouting,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          totalTokens: result.usage.totalTokens,
          groundingMetadata: (result.groundingMetadata ?? null) as never,
          requestedAt: result.requestedAt,
          respondedAt: result.respondedAt,
          textRaw: result.text,
          textPlain,
          finishReason: result.finishReason,
          temperature,
          latencyMs: result.latencyMs,
          providerRequestId: result.providerRequestId,
          rawResponse: result.rawResponse as never,
          analysisStatus: 'PENDING',
        },
        create: {
          organizationId: orgId,
          providerRunId: run.id,
          promptId: run.promptId,
          provider: result.provider,
          apiVersion: result.apiVersion,
          requestedModel: result.requestedModel,
          servedModel: result.servedModel,
          modelRouting: result.modelRouting,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          totalTokens: result.usage.totalTokens,
          groundingMetadata: (result.groundingMetadata ?? null) as never,
          requestedAt: result.requestedAt,
          respondedAt: result.respondedAt,
          textRaw: result.text,
          textPlain,
          finishReason: result.finishReason,
          temperature,
          latencyMs: result.latencyMs,
          providerRequestId: result.providerRequestId,
          rawResponse: result.rawResponse as never,
          analysisStatus: 'PENDING',
        },
      });

      // Replace provider-returned and grounding citations idempotently (preserving MODEL_STATED_URL)
      await tx.responseCitation.deleteMany({
        where: {
          aiResponseId: resp.id,
          evidenceType: { in: ['PROVIDER_CITATION', 'SEARCH_GROUNDING'] },
        },
      });

      for (const cit of result.providerCitations) {
        try {
          const { domain } = extractRegistrableDomain(cit.url);
          await tx.responseCitation.create({
            data: {
              organizationId: orgId,
              aiResponseId: resp.id,
              evidenceType: cit.evidenceType ?? 'PROVIDER_CITATION',
              url: cit.url,
              domain,
              title: cit.title ?? null,
            },
          });
        } catch {
          // skip invalid URL
        }
      }

      await tx.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: providerEnum,
          operation: 'benchmark',
          model: result.servedModel,
          units: 1,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          costUsd: result.usage.costUsd,
          referenceId: run.id,
          status: 'SUCCEEDED',
          credentialSource,
          providerCalled: true,
          attempt: run.attemptCount,
          latencyMs: result.latencyMs,
        },
      });

      await tx.providerRun.update({
        where: { id: run.id },
        data: {
          status: 'SUCCEEDED',
          errorKind: null,
          errorMessage: null,
          requestParams: (result.effectiveParams ?? {
            temperature,
            maxTokens,
            seed: seed ?? null,
            useGrounding,
          }) as never,
          finishedAt: new Date(),
        },
      });

      return resp;
    });

    await getQueues().analysis.add(
      'analysis.response',
      { orgId, aiResponseId: response.id },
      {
        jobId: `analyze-${response.id}-v1`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
      },
    );
  } catch (err) {
    const latencyMs = Date.now() - callStarted;
    const provErr =
      err instanceof ProviderError
        ? err
        : new ProviderError({
            kind: 'UPSTREAM_ERROR',
            message: err instanceof Error ? err.message : 'Unknown LLM error',
            retryable: true,
          });

    // Refund budget ONLY if the upstream provider was NOT called; otherwise commit and record usage.
    if (!upstreamCalled) {
      await Promise.all([
        budgetManager.refundReservation(benchmarkRes.reservationId),
        budgetManager.refundReservation(groundingReservationId),
      ]);
      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: providerEnum,
          operation: 'benchmark',
          model: run.llmModel.modelIdentifier,
          units: 0,
          referenceId: run.id,
          status: provErr.kind,
          credentialSource,
          providerCalled: false,
          attempt: run.attemptCount,
          latencyMs,
        },
      });
    } else {
      await Promise.all([
        budgetManager.commitReservation(benchmarkRes.reservationId),
        budgetManager.commitReservation(groundingReservationId),
      ]);

      // Record failure on distributed circuit breaker for upstream/availability errors
      if (provErr.kind !== 'CONTENT_FILTERED' && provErr.kind !== 'INVALID_REQUEST') {
        await circuitBreaker.recordFailure(providerKey, run.llmModel.modelIdentifier, provErr.kind);
      }

      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: providerEnum,
          operation: 'benchmark',
          model: run.llmModel.modelIdentifier,
          units: 1,
          referenceId: run.id,
          status: provErr.kind,
          credentialSource,
          providerCalled: true,
          attempt: run.attemptCount,
          latencyMs,
        },
      });
    }

    const isFinalAttempt = !provErr.retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 3);
    if (isFinalAttempt) {
      await prisma.providerRun.update({
        where: { id: run.id },
        data: {
          status: provErr.kind === 'QUOTA_EXHAUSTED' ? 'SKIPPED_BUDGET' : 'FAILED',
          errorKind: provErr.kind,
          errorMessage: provErr.message.slice(0, 500),
          finishedAt: new Date(),
        },
      });
    }

    if (!provErr.retryable) {
      throw new UnrecoverableError(provErr.message);
    }
    throw provErr;
  }
}

/**
 * Executes an independent web-search run (e.g., Tavily) with BYOK/atomic budget
 * accounting, repetition cache bypass, and non-destructive entity/aspect/sentiment
 * analysis of the resulting search titles and snippets.
 */
export async function processSearchExecute(
  job: Job<{ orgId: string; batchId: string; searchRunId: string }>,
): Promise<void> {
  const { orgId, batchId, searchRunId } = job.data;
  const env = getEnv();

  const claim = await prisma.searchRun.updateMany({
    where: { id: searchRunId, organizationId: orgId, status: { in: ['PENDING', 'RUNNING'] } },
    data: { status: 'RUNNING' },
  });
  if (claim.count === 0) return;

  await prisma.runBatch.updateMany({
    where: { id: batchId, status: 'QUEUED' },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  const searchRun = await prisma.searchRun.findUniqueOrThrow({
    where: { id: searchRunId },
  });

  const params = (searchRun.params ?? {}) as {
    country?: string;
    maxResults?: number;
    depth?: 'basic' | 'advanced';
    bypassCache?: boolean;
  };
  const depth: 'basic' | 'advanced' = params.depth === 'advanced' ? 'advanced' : 'basic';
  const expectedCredits = depth === 'advanced' ? 2 : 1;
  const bypassCache = Boolean(params.bypassCache) || searchRun.repetitionIndex > 0;

  const searchProviderKey = (searchRun.providerKey || env.DEFAULT_SEARCH_PROVIDER).trim().toLowerCase();
  const searchProviderEnum: 'SEARXNG' | 'TAVILY' = searchProviderKey === 'tavily' ? 'TAVILY' : 'SEARXNG';
  const searchBreakerModel = searchProviderKey;

  if (await circuitBreaker.isOpen(searchProviderKey, searchBreakerModel)) {
    await prisma.searchRun.update({
      where: { id: searchRun.id },
      data: {
        status: 'SKIPPED_PROVIDER_UNAVAILABLE',
        errorKind: 'CIRCUIT_OPEN',
        errorMessage: `Circuit breaker open for ${searchProviderKey}; skipped without consuming retries or budget`,
      },
    });
    return;
  }

  let cred: { apiKey: string | null; source: 'byok' | 'platform' | 'none' } = {
    apiKey: null,
    source: 'platform',
  };
  if (searchProviderEnum === 'TAVILY') {
    try {
      cred = await resolveProviderCredential(orgId, 'TAVILY');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to resolve Tavily credential';
      await prisma.searchRun.update({
        where: { id: searchRun.id },
        data: {
          status: 'FAILED',
          errorKind: 'AUTH_FAILED',
          errorMessage: msg.slice(0, 500),
        },
      });
      throw new UnrecoverableError(msg);
    }
  }

  const credentialSource = cred.source === 'byok' ? 'byok' : 'platform';

  const reservation = await budgetManager.reserveBudget({
    orgId,
    provider: searchProviderEnum,
    operation: 'search',
    units: expectedCredits,
    credentialSource: cred.source,
  });

  if (!reservation.reserved) {
    await prisma.searchRun.update({
      where: { id: searchRun.id },
      data: {
        status: 'SKIPPED_BUDGET',
        errorKind: 'QUOTA_EXHAUSTED',
        errorMessage: reservation.reason ?? `${searchProviderEnum} search budget exhausted`,
      },
    });
    return;
  }

  const provider = getSearchProvider(searchProviderKey);
  let upstreamCalled = false;
  const callStarted = Date.now();
  const attempt = job.attemptsMade + 1;

  try {
    if (env.PROVIDER_MODE === 'live' && searchProviderEnum === 'TAVILY' && !cred.apiKey) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: 'TAVILY_API_KEY is not configured (neither organization BYOK nor platform key)',
        retryable: false,
      });
    }

    upstreamCalled = true;
    const res = await provider.search({
      query: searchRun.queryText,
      country: params.country,
      maxResults: params.maxResults ?? 10,
      depth,
      bypassCache,
      apiKey: cred.apiKey ?? undefined,
      credentialSource,
    });

    await circuitBreaker.recordSuccess(searchProviderKey, searchBreakerModel);

    // If served from Redis cache, upstream search was NOT called — refund the reservation!
    if (res.cacheHit) {
      await budgetManager.refundReservation(reservation.reservationId);
    } else {
      await budgetManager.commitReservation(reservation.reservationId);
    }

    const brandDomains = await prisma.brandDomain.findMany({
      where: { organizationId: orgId },
      include: { brand: { select: { id: true, kind: true } } },
    });
    const domainOwnerMap = new Map(brandDomains.map((bd) => [bd.domain.toLowerCase(), bd.brand]));

    const savedResults = await prisma.$transaction(async (tx) => {
      const persisted: Array<{ id: string; title: string; snippet: string }> = [];

      for (const item of res.results) {
        let norm;
        try {
          norm = normalizeWebUrl(item.url);
        } catch {
          continue;
        }
        const category = classifySourceCategory(norm.urlNormalized, norm.domain, item.title);
        const webSource = await tx.webSource.upsert({
          where: { urlHash: norm.urlHash },
          update: { title: item.title, sourceCategory: category, lastSeenAt: new Date() },
          create: {
            urlNormalized: norm.urlNormalized,
            urlHash: norm.urlHash,
            domain: norm.domain,
            host: norm.host,
            title: item.title,
            sourceCategory: category,
          },
        });

        const ownerBrand = domainOwnerMap.get(norm.domain.toLowerCase());
        const ownership = ownerBrand
          ? ownerBrand.kind === 'PRIMARY'
            ? 'OWNED'
            : 'COMPETITOR'
          : 'THIRD_PARTY';

        const saved = await tx.searchResult.upsert({
          where: { searchRunId_rank: { searchRunId: searchRun.id, rank: item.rank } },
          update: {
            webSourceId: webSource.id,
            score: item.score,
            snippet: item.snippet,
            publishedDate: item.publishedDate,
            ownership,
            ownerBrandId: ownerBrand?.id ?? null,
          },
          create: {
            organizationId: orgId,
            searchRunId: searchRun.id,
            webSourceId: webSource.id,
            rank: item.rank,
            score: item.score,
            snippet: item.snippet,
            publishedDate: item.publishedDate,
            ownership,
            ownerBrandId: ownerBrand?.id ?? null,
          },
          select: { id: true },
        });
        persisted.push({ id: saved.id, title: item.title, snippet: item.snippet });
      }

      await tx.searchRun.update({
        where: { id: searchRun.id },
        data: {
          status: 'SUCCEEDED',
          errorKind: null,
          errorMessage: null,
          cacheHit: res.cacheHit,
          creditsUsed: res.creditsUsed,
          latencyMs: res.latencyMs,
          rawResponse: res.raw as never,
        },
      });

      await tx.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: searchProviderEnum,
          operation: 'search',
          units: res.cacheHit ? 0 : res.creditsUsed,
          referenceId: searchRun.id,
          status: res.cacheHit ? 'CACHE_HIT' : 'SUCCEEDED',
          credentialSource,
          providerCalled: !res.cacheHit,
          attempt,
          latencyMs: res.latencyMs,
        },
      });

      return persisted;
    });

    // AFTER saving SearchResults: extract brand mentions, detect aspects, and predict sentiment
    // on each search result's title + snippet (non-destructively) and set searchRun.analyzedAt.
    try {
      const [brands, activeSentimentModel] = await Promise.all([
        prisma.brand.findMany({
          where: { organizationId: orgId, deletedAt: null, monitoringActive: true },
          include: { aliases: true },
        }),
        prisma.modelVersion.findFirst({
          where: { task: 'SENTIMENT', status: 'ACTIVE' },
        }),
      ]);

      if (brands.length > 0 && savedResults.length > 0) {
        const entityInput = brands.map((b) => ({
          brand_id: b.id,
          name: b.name,
          description: b.description,
          aliases: b.aliases.map((a) => ({
            alias_id: a.id,
            alias: a.alias,
            case_sensitive: a.caseSensitive,
            is_ambiguous: a.isAmbiguous,
            context_keywords: a.contextKeywords,
          })),
        }));
        const brandNameById = new Map(brands.map((b) => [b.id, b.name]));
        const now = new Date();

        const sentimentQueue: Array<{
          mentionId: string;
          aspect: string;
          text: string;
          target_brand: string;
        }> = [];

        for (const sr of savedResults) {
          const combinedText = [sr.title, sr.snippet].filter(Boolean).join('. ').trim();
          if (!combinedText) continue;

          const extracted = await mlClient.extractEntities(combinedText, entityInput);

          // Non-destructive supersession of prior mentions for this SearchResult
          await prisma.brandMention.updateMany({
            where: {
              searchResultId: sr.id,
              sourceType: 'SEARCH_RESULT',
              supersededAt: null,
            },
            data: { supersededAt: now },
          });

          for (const m of extracted) {
            const isAccepted = m.confidence >= 0.6;
            const created = await prisma.brandMention.create({
              data: {
                organizationId: orgId,
                brandId: m.brand_id,
                aliasId: m.alias_id ?? null,
                sourceType: 'SEARCH_RESULT',
                searchResultId: sr.id,
                matchedText: m.matched_text,
                charStart: m.char_start,
                charEnd: m.char_end,
                sentenceText: m.sentence_text,
                contextText: m.context_text,
                matchType: m.match_type,
                confidence: m.confidence,
                isAccepted,
              },
            });

            if (activeSentimentModel && isAccepted) {
              const aspects = await mlClient.detectAspects(created.contextText);
              for (const asp of aspects) {
                sentimentQueue.push({
                  mentionId: created.id,
                  aspect: asp,
                  text: created.contextText,
                  target_brand: brandNameById.get(created.brandId) ?? '',
                });
              }
            }
          }
        }

        if (activeSentimentModel && sentimentQueue.length > 0) {
          const preds = await mlClient.predictSentiment(
            sentimentQueue.map((s) => ({
              text: s.text,
              target_brand: s.target_brand,
              aspect: s.aspect,
            })),
          );

          for (let i = 0; i < sentimentQueue.length; i += 1) {
            const item = sentimentQueue[i]!;
            const pred = preds[i];
            if (!pred) continue;
            await prisma.sentimentPrediction.upsert({
              where: {
                brandMentionId_aspect_modelVersionId: {
                  brandMentionId: item.mentionId,
                  aspect: item.aspect as never,
                  modelVersionId: activeSentimentModel.id,
                },
              },
              update: {
                label: pred.label,
                probabilities: pred.probabilities as never,
                confidence: pred.confidence,
              },
              create: {
                organizationId: orgId,
                brandMentionId: item.mentionId,
                modelVersionId: activeSentimentModel.id,
                aspect: item.aspect as never,
                label: pred.label,
                probabilities: pred.probabilities as never,
                confidence: pred.confidence,
                inputTextHash: sha256Hex(`${item.target_brand}|${item.aspect}|${item.text}`),
              },
            });
          }
        }
      }

      await prisma.searchRun.update({
        where: { id: searchRun.id },
        data: { analyzedAt: new Date() },
      });
    } catch (analysisErr) {
      logger.error(
        { err: analysisErr, searchRunId: searchRun.id },
        'SearchResult mention/sentiment analysis failed (search results preserved)',
      );
    }
  } catch (err) {
    const latencyMs = Date.now() - callStarted;
    const provErr =
      err instanceof ProviderError
        ? err
        : new ProviderError({
            kind: 'UPSTREAM_ERROR',
            message: err instanceof Error ? err.message : `Unknown ${searchProviderKey} error`,
            retryable: true,
          });

    if (upstreamCalled && provErr.kind !== 'INVALID_REQUEST' && provErr.kind !== 'AUTH_FAILED') {
      await circuitBreaker.recordFailure(searchProviderKey, searchBreakerModel);
    }

    if (!upstreamCalled) {
      await budgetManager.refundReservation(reservation.reservationId);
      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: searchProviderEnum,
          operation: 'search',
          units: 0,
          referenceId: searchRun.id,
          status: provErr.kind,
          credentialSource,
          providerCalled: false,
          attempt,
          latencyMs,
        },
      });
    } else {
      await budgetManager.commitReservation(reservation.reservationId);
      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: searchProviderEnum,
          operation: 'search',
          units: expectedCredits,
          referenceId: searchRun.id,
          status: provErr.kind,
          credentialSource,
          providerCalled: true,
          attempt,
          latencyMs,
        },
      });
    }

    const isFinalAttempt = !provErr.retryable || job.attemptsMade + 1 >= (job.opts.attempts ?? 3);
    if (isFinalAttempt) {
      await prisma.searchRun.update({
        where: { id: searchRun.id },
        data: {
          status: provErr.kind === 'QUOTA_EXHAUSTED' ? 'SKIPPED_BUDGET' : 'FAILED',
          errorKind: provErr.kind,
          errorMessage: provErr.message.slice(0, 500),
        },
      });
    }
    if (!provErr.retryable) throw new UnrecoverableError(provErr.message);
    throw provErr;
  }
}

/**
 * Non-destructively analyzes an `ai_responses` row:
 * - Never deletes historical `BrandMention` or `SentimentPrediction` rows; marks previous
 *   active mentions with `supersededAt = now`.
 * - Snapshots existing `ResponseFeature` into `ResponseFeatureSnapshot` before updating.
 * - Persists provider, requestedModel, and analyzerVersion on `ResponseFeature`.
 */
export async function processAnalyzeResponse(
  job: Job<{ orgId: string; aiResponseId: string }>,
): Promise<void> {
  const { orgId, aiResponseId } = job.data;

  const response = await prisma.aiResponse.findFirst({
    where: { id: aiResponseId, organizationId: orgId },
  });
  if (!response) return;

  await prisma.aiResponse.update({
    where: { id: response.id },
    data: { analysisStatus: 'RUNNING' },
  });

  try {
    const [brands, activeSentimentModel] = await Promise.all([
      prisma.brand.findMany({
        where: { organizationId: orgId, deletedAt: null, monitoringActive: true },
        include: { aliases: true },
      }),
      prisma.modelVersion.findFirst({
        where: { task: 'SENTIMENT', status: 'ACTIVE' },
      }),
    ]);

    const entityInput = brands.map((b) => ({
      brand_id: b.id,
      name: b.name,
      description: b.description,
      aliases: b.aliases.map((a) => ({
        alias_id: a.id,
        alias: a.alias,
        case_sensitive: a.caseSensitive,
        is_ambiguous: a.isAmbiguous,
        context_keywords: a.contextKeywords,
      })),
    }));

    const brandNameById = new Map(brands.map((b) => [b.id, b.name]));
    const extracted = await mlClient.extractEntities(response.textPlain, entityInput);
    const now = new Date();

    // Non-destructive re-analysis: supersede active mentions instead of deleting them!
    // Preserves all historical BrandMention, SentimentPrediction, and AnnotationTask rows.
    const createdMentions = await prisma.$transaction(async (tx) => {
      await tx.brandMention.updateMany({
        where: {
          aiResponseId: response.id,
          sourceType: 'AI_RESPONSE',
          supersededAt: null,
        },
        data: { supersededAt: now },
      });

      const inserted: Array<{
        id: string;
        brandId: string;
        contextText: string;
        isAccepted: boolean;
      }> = [];

      for (const m of extracted) {
        const isAccepted = m.confidence >= 0.6;
        const created = await tx.brandMention.create({
          data: {
            organizationId: orgId,
            brandId: m.brand_id,
            aliasId: m.alias_id ?? null,
            sourceType: 'AI_RESPONSE',
            aiResponseId: response.id,
            matchedText: m.matched_text,
            charStart: m.char_start,
            charEnd: m.char_end,
            sentenceText: m.sentence_text,
            contextText: m.context_text,
            matchType: m.match_type,
            confidence: m.confidence,
            isAccepted,
          },
        });
        inserted.push({
          id: created.id,
          brandId: created.brandId,
          contextText: created.contextText,
          isAccepted,
        });
      }

      return inserted;
    });

    // Aspect detection + sentiment prediction for accepted mentions
    if (activeSentimentModel && createdMentions.length > 0) {
      const sentimentQueue: Array<{
        mentionId: string;
        aspect: string;
        text: string;
        target_brand: string;
      }> = [];

      for (const m of createdMentions) {
        if (!m.isAccepted) continue;
        const aspects = await mlClient.detectAspects(m.contextText);
        for (const asp of aspects) {
          sentimentQueue.push({
            mentionId: m.id,
            aspect: asp,
            text: m.contextText,
            target_brand: brandNameById.get(m.brandId) ?? '',
          });
        }
      }

      if (sentimentQueue.length > 0) {
        const preds = await mlClient.predictSentiment(
          sentimentQueue.map((s) => ({
            text: s.text,
            target_brand: s.target_brand,
            aspect: s.aspect,
          })),
        );

        for (let i = 0; i < sentimentQueue.length; i += 1) {
          const item = sentimentQueue[i]!;
          const pred = preds[i];
          if (!pred) continue;
          await prisma.sentimentPrediction.upsert({
            where: {
              brandMentionId_aspect_modelVersionId: {
                brandMentionId: item.mentionId,
                aspect: item.aspect as never,
                modelVersionId: activeSentimentModel.id,
              },
            },
            update: {
              label: pred.label,
              probabilities: pred.probabilities as never,
              confidence: pred.confidence,
            },
            create: {
              organizationId: orgId,
              brandMentionId: item.mentionId,
              modelVersionId: activeSentimentModel.id,
              aspect: item.aspect as never,
              label: pred.label,
              probabilities: pred.probabilities as never,
              confidence: pred.confidence,
              inputTextHash: sha256Hex(`${item.target_brand}|${item.aspect}|${item.text}`),
            },
          });
        }
      }
    }

    // Extract unverified MODEL_STATED_URLs (kept strictly separate from PROVIDER_CITATION and SEARCH_GROUNDING)
    await prisma.responseCitation.deleteMany({
      where: { aiResponseId: response.id, evidenceType: 'MODEL_STATED_URL' },
    });
    const statedUrls = extractModelStatedUrls(response.textRaw);
    if (statedUrls.length > 0) {
      await prisma.responseCitation.createMany({
        data: statedUrls.map((u) => ({
          organizationId: orgId,
          aiResponseId: response.id,
          evidenceType: 'MODEL_STATED_URL',
          url: u.url,
          domain: u.domain,
          charStart: u.charStart,
          verified: 'UNCHECKED',
        })),
      });
    }

    // Compute per-response features (rank by order of first accepted appearance)
    const answerFormat = classifyAnswerFormat(response.textRaw);
    const mentionCounts: Record<string, number> = {};
    const brandRanks: Record<string, number> = {};
    let nextRank = 1;
    for (const m of createdMentions) {
      if (!m.isAccepted) continue;
      mentionCounts[m.brandId] = (mentionCounts[m.brandId] ?? 0) + 1;
      if (brandRanks[m.brandId] === undefined) {
        brandRanks[m.brandId] = nextRank;
        nextRank += 1;
      }
    }

    const mentionedBrandIds = Object.keys(mentionCounts);
    const wordCount = response.textPlain.split(/\s+/).filter(Boolean).length;

    // Snapshot existing ResponseFeature before updating (preserves feature history)
    await prisma.$transaction(async (tx) => {
      const existingFeature = await tx.responseFeature.findUnique({
        where: { aiResponseId: response.id },
      });

      if (existingFeature) {
        await tx.responseFeatureSnapshot.create({
          data: {
            organizationId: orgId,
            aiResponseId: response.id,
            analyzerVersion: existingFeature.analyzerVersion,
            answerFormat: existingFeature.answerFormat,
            mentionedBrandIds: existingFeature.mentionedBrandIds,
            brandRanks: existingFeature.brandRanks as never,
            mentionCounts: existingFeature.mentionCounts as never,
            wordCount: existingFeature.wordCount,
            originalCreatedAt: existingFeature.createdAt,
            supersededAt: now,
          },
        });
      }

      await tx.responseFeature.upsert({
        where: { aiResponseId: response.id },
        update: {
          servedModel: response.servedModel,
          requestedModel: response.requestedModel,
          provider: response.provider,
          analyzerVersion: response.analyzerVersion,
          answerFormat,
          mentionedBrandIds,
          brandRanks: brandRanks as never,
          mentionCounts: mentionCounts as never,
          wordCount,
        },
        create: {
          aiResponseId: response.id,
          organizationId: orgId,
          promptId: response.promptId,
          servedModel: response.servedModel,
          requestedModel: response.requestedModel,
          provider: response.provider,
          analyzerVersion: response.analyzerVersion,
          runDate: new Date(response.createdAt.toISOString().slice(0, 10)),
          answerFormat,
          mentionedBrandIds,
          brandRanks: brandRanks as never,
          mentionCounts: mentionCounts as never,
          wordCount,
        },
      });

      await tx.aiResponse.update({
        where: { id: response.id },
        data: { analysisStatus: 'SUCCEEDED' },
      });
    });
  } catch (err) {
    logger.error({ err, aiResponseId }, 'Response analysis failed');
    await prisma.aiResponse.update({
      where: { id: response.id },
      data: { analysisStatus: 'FAILED' },
    });
    throw err;
  }
}

/**
 * Finalizes a RunBatch once all LLM and Search child jobs have settled.
 */
export async function processBatchFinalize(
  job: Job<{ orgId: string; batchId: string }>,
): Promise<void> {
  const { orgId, batchId } = job.data;

  const [providerRuns, searchRuns] = await Promise.all([
    prisma.providerRun.findMany({ where: { runBatchId: batchId }, select: { status: true } }),
    prisma.searchRun.findMany({
      where: { runBatchId: batchId },
      select: { status: true, cacheHit: true },
    }),
  ]);

  const llmTotal = providerRuns.length;
  const llmSucceeded = providerRuns.filter((r) => r.status === 'SUCCEEDED').length;
  const llmSkippedBudget = providerRuns.filter((r) => r.status === 'SKIPPED_BUDGET').length;
  const llmSkippedUnavailable = providerRuns.filter(
    (r) => r.status === 'SKIPPED_PROVIDER_UNAVAILABLE',
  ).length;
  const llmFailed = providerRuns.filter((r) => r.status === 'FAILED').length;

  const searchTotal = searchRuns.length;
  const searchSucceeded = searchRuns.filter((r) => r.status === 'SUCCEEDED').length;
  const searchSkippedBudget = searchRuns.filter((r) => r.status === 'SKIPPED_BUDGET').length;
  const searchFailed = searchRuns.filter((r) => r.status === 'FAILED').length;
  const searchCacheHits = searchRuns.filter(
    (r) => r.status === 'SUCCEEDED' && r.cacheHit,
  ).length;

  const totalSucceeded = llmSucceeded + searchSucceeded;
  const totalNonSucceeded =
    llmTotal - llmSucceeded + (searchTotal - searchSucceeded);

  const status =
    totalNonSucceeded === 0 ? 'COMPLETED' : totalSucceeded > 0 ? 'PARTIAL' : 'FAILED';

  await prisma.runBatch.update({
    where: { id: batchId },
    data: {
      status,
      finishedAt: new Date(),
      counts: {
        llmTotal,
        llmSucceeded,
        llmFailed,
        llmSkippedBudget,
        llmSkippedUnavailable,
        searchTotal,
        searchSucceeded,
        searchFailed,
        searchSkippedBudget,
        searchCacheHits,
      },
    },
  });

  if (llmSucceeded > 0) {
    await getQueues().opportunities.add(
      'opportunities.score',
      { orgId },
      { jobId: `opp-${orgId}-${batchId}`, delay: 3000 },
    );
  }
}

export async function processOpportunitiesScore(job: Job<{ orgId: string }>): Promise<void> {
  await recomputePromptGapOpportunities(job.data.orgId);
}

/**
 * Runs a structured website GEO audit for a registered brand domain (own or competitor,
 * static HTML or optional isolated JS rendering).
 */
export async function processSiteAudit(
  job: Job<{ orgId: string; auditId: string }>,
): Promise<void> {
  const { orgId, auditId } = job.data;
  const audit = await prisma.siteAudit.findFirst({
    where: { id: auditId, organizationId: orgId },
    include: { brand: { include: { domains: true } } },
  });
  if (!audit) return;

  await prisma.siteAudit.update({
    where: { id: audit.id },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  try {
    const allowedDomains = audit.brand.domains.map((d) => d.domain);
    const { pages, skipped } = await crawlSiteBasic({
      rootUrl: audit.rootUrl,
      brandName: audit.brand.name,
      allowedDomains,
      maxPages: audit.maxPages,
      targetKind: audit.targetKind,
      renderMode: audit.renderMode,
    });

    await prisma.$transaction(async (tx) => {
      // Clear any partial findings from a previous attempt of the same audit ID
      await tx.auditFinding.deleteMany({ where: { siteAuditId: audit.id } });

      for (const p of pages) {
        const pageRow = await tx.auditPage.upsert({
          where: { siteAuditId_url: { siteAuditId: audit.id, url: p.url } },
          update: {
            statusCode: p.statusCode,
            contentType: p.contentType,
            title: p.title,
            metaDescription: p.metaDescription,
            canonicalUrl: p.canonicalUrl ?? null,
            h1Count: p.h1Count,
            headings: p.headings as never,
            wordCount: p.wordCount,
            rawWordCount: p.rawWordCount ?? null,
            jsonldTypes: p.jsonldTypes,
            schemaErrors: (p.schemaErrors ?? []) as never,
            internalLinksOut: p.internalLinksOut,
            internalLinksIn: p.internalLinksIn ?? null,
            lastModified: p.lastModified,
            contentHash: p.contentHash,
            textExcerpt: p.textExcerpt,
          },
          create: {
            organizationId: orgId,
            siteAuditId: audit.id,
            url: p.url,
            statusCode: p.statusCode,
            contentType: p.contentType,
            depth: p.depth,
            title: p.title,
            metaDescription: p.metaDescription,
            canonicalUrl: p.canonicalUrl ?? null,
            h1Count: p.h1Count,
            headings: p.headings as never,
            wordCount: p.wordCount,
            rawWordCount: p.rawWordCount ?? null,
            jsonldTypes: p.jsonldTypes,
            schemaErrors: (p.schemaErrors ?? []) as never,
            internalLinksOut: p.internalLinksOut,
            internalLinksIn: p.internalLinksIn ?? null,
            lastModified: p.lastModified,
            contentHash: p.contentHash,
            textExcerpt: p.textExcerpt,
          },
        });

        if (p.findings.length > 0) {
          await tx.auditFinding.createMany({
            data: p.findings.map((f) => ({
              organizationId: orgId,
              siteAuditId: audit.id,
              auditPageId: pageRow.id,
              code: f.code,
              category: f.category,
              severity: f.severity,
              assertionType: f.assertionType ?? 'OBSERVED',
              message: f.message,
              recommendation: f.recommendation,
              evidence: f.evidence as never,
            })),
          });
        }
      }

      const allFindings = pages.flatMap((p) => p.findings);
      const highCount = allFindings.filter((f) => f.severity === 'HIGH').length;
      const medCount = allFindings.filter((f) => f.severity === 'MEDIUM').length;
      const lowCount = allFindings.filter((f) => f.severity === 'LOW').length;
      const observedFindings = allFindings.filter(
        (f) => (f.assertionType ?? 'OBSERVED') === 'OBSERVED',
      ).length;
      const recommendationFindings = allFindings.filter(
        (f) => f.assertionType === 'RECOMMENDATION',
      ).length;
      const inferredFindings = allFindings.filter(
        (f) => f.assertionType === 'INFERRED',
      ).length;
      const heuristicScore =
        pages.length > 0
          ? Math.max(0, Math.round(100 - (highCount * 10 + medCount * 4) / pages.length))
          : 0;

      await tx.siteAudit.update({
        where: { id: audit.id },
        data: {
          status: 'COMPLETED',
          pagesCrawled: pages.length,
          pagesSkipped: skipped as never,
          summaryScores: {
            overallHeuristicScore: heuristicScore,
            highSeverityFindings: highCount,
            mediumSeverityFindings: medCount,
            lowSeverityFindings: lowCount,
            observedFindings,
            recommendationFindings,
            inferredFindings,
            targetKind: audit.targetKind,
            renderMode: audit.renderMode,
            note: 'Internal readability heuristic — does not guarantee AI citations',
          } as never,
          finishedAt: new Date(),
        },
      });
    });
  } catch (err) {
    await prisma.siteAudit.update({
      where: { id: audit.id },
      data: {
        status: 'FAILED',
        error: err instanceof Error ? err.message.slice(0, 500) : 'Audit failed',
        finishedAt: new Date(),
      },
    });
    throw err;
  }
}
