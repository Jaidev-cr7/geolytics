import { UnrecoverableError, type Job } from 'bullmq';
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
} from '../modules/providers/budget.js';
import { BENCHMARK_SYSTEM_PROMPT } from '../modules/providers/types.js';
import { getQueues } from './queues.js';

/**
 * Executes a single OpenRouter benchmark run with DB-first idempotency.
 */
export async function processLlmExecute(
  job: Job<{ orgId: string; batchId: string; providerRunId: string }>,
): Promise<void> {
  const { orgId, batchId, providerRunId } = job.data;

  // Idempotent claim: skip if already SUCCEEDED or CANCELLED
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

  const breakerKey = `openrouter:${run.llmModel.modelIdentifier}`;
  if (circuitBreaker.isOpen(breakerKey)) {
    throw new Error(`Circuit breaker open for ${breakerKey}`);
  }

  const fits = await budgetManager.canSpendOpenRouter('benchmark', 1);
  if (!fits) {
    await prisma.providerRun.update({
      where: { id: run.id },
      data: {
        status: 'SKIPPED_BUDGET',
        errorKind: 'QUOTA_EXHAUSTED',
        errorMessage: 'Daily OpenRouter benchmark reserve exhausted',
        finishedAt: new Date(),
      },
    });
    return;
  }

  const cfg = (run.runBatch.config ?? {}) as { temperature?: number; maxTokens?: number };
  const provider = getLlmProvider();

  try {
    const result = await provider.generate({
      model: run.llmModel.modelIdentifier,
      messages: [
        { role: 'system', content: BENCHMARK_SYSTEM_PROMPT },
        { role: 'user', content: run.finalPromptText },
      ],
      temperature: cfg.temperature ?? 0.7,
      maxTokens: cfg.maxTokens ?? 800,
    });
    await budgetManager.recordOpenRouterUsage('benchmark', 1);

    circuitBreaker.recordSuccess(breakerKey);
    const textPlain = normalizeAnswerText(result.text);

    const response = await prisma.$transaction(async (tx) => {
      const resp = await tx.aiResponse.upsert({
        where: { providerRunId: run.id },
        update: {
          servedModel: result.servedModel,
          textRaw: result.text,
          textPlain,
          finishReason: result.finishReason,
          latencyMs: result.latencyMs,
          providerRequestId: result.providerRequestId,
          rawResponse: result.rawResponse as never,
          analysisStatus: 'PENDING',
        },
        create: {
          organizationId: orgId,
          providerRunId: run.id,
          promptId: run.promptId,
          requestedModel: run.llmModel.modelIdentifier,
          servedModel: result.servedModel,
          textRaw: result.text,
          textPlain,
          finishReason: result.finishReason,
          temperature: cfg.temperature ?? 0.7,
          latencyMs: result.latencyMs,
          providerRequestId: result.providerRequestId,
          rawResponse: result.rawResponse as never,
          analysisStatus: 'PENDING',
        },
      });

      // Store provider-returned citations (if any)
      for (const cit of result.providerCitations) {
        try {
          const { domain } = extractRegistrableDomain(cit.url);
          await tx.responseCitation.create({
            data: {
              organizationId: orgId,
              aiResponseId: resp.id,
              evidenceType: 'PROVIDER_CITATION',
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
          provider: 'OPENROUTER',
          operation: 'benchmark',
          model: result.servedModel,
          units: 1,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          costUsd: result.usage.costUsd,
          referenceId: run.id,
          status: 'SUCCEEDED',
        },
      });

      await tx.providerRun.update({
        where: { id: run.id },
        data: { status: 'SUCCEEDED', finishedAt: new Date() },
      });

      return resp;
    });

    await getQueues().analysis.add(
      'analysis.response',
      { orgId, aiResponseId: response.id },
      { jobId: `analyze-${response.id}-v1`, attempts: 5, backoff: { type: 'exponential', delay: 5000 } },
    );
  } catch (err) {
    circuitBreaker.recordFailure(breakerKey);
    const provErr =
      err instanceof ProviderError
        ? err
        : new ProviderError({
            kind: 'UPSTREAM_ERROR',
            message: err instanceof Error ? err.message : 'Unknown LLM error',
            retryable: true,
          });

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
      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: 'OPENROUTER',
          operation: 'benchmark',
          model: run.llmModel.modelIdentifier,
          units: 1,
          referenceId: run.id,
          status: provErr.kind,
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
 * Executes a single independent Tavily web-search run for a prompt.
 */
export async function processSearchExecute(
  job: Job<{ orgId: string; batchId: string; searchRunId: string }>,
): Promise<void> {
  const { orgId, searchRunId } = job.data;

  const claim = await prisma.searchRun.updateMany({
    where: { id: searchRunId, organizationId: orgId, status: { in: ['PENDING', 'RUNNING'] } },
    data: { status: 'RUNNING' },
  });
  if (claim.count === 0) return;

  const searchRun = await prisma.searchRun.findUniqueOrThrow({
    where: { id: searchRunId },
  });

  const fits = await budgetManager.canSpendTavily(1);
  if (!fits) {
    await prisma.searchRun.update({
      where: { id: searchRun.id },
      data: {
        status: 'SKIPPED_BUDGET',
        errorKind: 'QUOTA_EXHAUSTED',
        errorMessage: 'Tavily credit budget exhausted',
      },
    });
    return;
  }

  const params = (searchRun.params ?? {}) as { country?: string; maxResults?: number };
  const provider = getSearchProvider();

  try {
    const res = await provider.search({
      query: searchRun.queryText,
      country: params.country,
      maxResults: params.maxResults ?? 10,
      depth: 'basic',
    });

    if (!res.cacheHit && res.creditsUsed > 0) {
      await budgetManager.recordTavilyUsage(res.creditsUsed);
    }

    const brandDomains = await prisma.brandDomain.findMany({
      where: { organizationId: orgId },
      include: { brand: { select: { id: true, kind: true } } },
    });
    const domainOwnerMap = new Map(brandDomains.map((bd) => [bd.domain.toLowerCase(), bd.brand]));

    await prisma.$transaction(async (tx) => {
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

        await tx.searchResult.upsert({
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
        });
      }

      await tx.searchRun.update({
        where: { id: searchRun.id },
        data: {
          status: 'SUCCEEDED',
          cacheHit: res.cacheHit,
          creditsUsed: res.creditsUsed,
          latencyMs: res.latencyMs,
          rawResponse: res.raw as never,
        },
      });

      await tx.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: 'TAVILY',
          operation: 'search',
          units: res.creditsUsed,
          referenceId: searchRun.id,
          status: res.cacheHit ? 'CACHE_HIT' : 'SUCCEEDED',
        },
      });
    });
  } catch (err) {
    const provErr =
      err instanceof ProviderError
        ? err
        : new ProviderError({
            kind: 'UPSTREAM_ERROR',
            message: err instanceof Error ? err.message : 'Unknown Tavily error',
            retryable: true,
          });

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
 * Analyzes an `ai_responses` row: extracts brand/competitor mentions, aspects,
 * aspect-based sentiment, model-stated URLs, answer format, and `response_features`.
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
        where: { organizationId: orgId, deletedAt: null },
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

    // Clear previous mentions for idempotent re-analysis
    await prisma.brandMention.deleteMany({
      where: { aiResponseId: response.id, sourceType: 'AI_RESPONSE' },
    });

    const createdMentions: Array<{ id: string; brandId: string; contextText: string; isAccepted: boolean }> = [];
    for (const m of extracted) {
      const isAccepted = m.confidence >= 0.6;
      const created = await prisma.brandMention.create({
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
      createdMentions.push({
        id: created.id,
        brandId: created.brandId,
        contextText: created.contextText,
        isAccepted,
      });
    }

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

    // Extract unverified MODEL_STATED_URLs (kept strictly separate from PROVIDER_CITATION)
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

    await prisma.responseFeature.upsert({
      where: { aiResponseId: response.id },
      update: {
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
        runDate: new Date(response.createdAt.toISOString().slice(0, 10)),
        answerFormat,
        mentionedBrandIds,
        brandRanks: brandRanks as never,
        mentionCounts: mentionCounts as never,
        wordCount,
      },
    });

    await prisma.aiResponse.update({
      where: { id: response.id },
      data: { analysisStatus: 'SUCCEEDED' },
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
    prisma.searchRun.findMany({ where: { runBatchId: batchId }, select: { status: true } }),
  ]);

  const llmSucceeded = providerRuns.filter((r) => r.status === 'SUCCEEDED').length;
  const llmFailed = providerRuns.filter((r) => r.status !== 'SUCCEEDED').length;
  const searchSucceeded = searchRuns.filter((r) => r.status === 'SUCCEEDED').length;
  const searchFailed = searchRuns.filter((r) => r.status !== 'SUCCEEDED').length;

  const totalSucceeded = llmSucceeded + searchSucceeded;
  const totalFailed = llmFailed + searchFailed;

  const status =
    totalFailed === 0 ? 'COMPLETED' : totalSucceeded > 0 ? 'PARTIAL' : 'FAILED';

  await prisma.runBatch.update({
    where: { id: batchId },
    data: {
      status,
      finishedAt: new Date(),
      counts: {
        llmTotal: providerRuns.length,
        llmSucceeded,
        llmFailed,
        searchTotal: searchRuns.length,
        searchSucceeded,
        searchFailed,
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
 * Runs a P0 basic structured website audit for a registered brand domain.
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
    });

    await prisma.$transaction(async (tx) => {
      for (const p of pages) {
        const pageRow = await tx.auditPage.upsert({
          where: { siteAuditId_url: { siteAuditId: audit.id, url: p.url } },
          update: {
            statusCode: p.statusCode,
            contentType: p.contentType,
            title: p.title,
            metaDescription: p.metaDescription,
            h1Count: p.h1Count,
            headings: p.headings as never,
            wordCount: p.wordCount,
            jsonldTypes: p.jsonldTypes,
            internalLinksOut: p.internalLinksOut,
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
            h1Count: p.h1Count,
            headings: p.headings as never,
            wordCount: p.wordCount,
            jsonldTypes: p.jsonldTypes,
            internalLinksOut: p.internalLinksOut,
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
              message: f.message,
              recommendation: f.recommendation,
              evidence: f.evidence as never,
            })),
          });
        }
      }

      const highCount = pages.reduce(
        (acc, p) => acc + p.findings.filter((f) => f.severity === 'HIGH').length,
        0,
      );
      const medCount = pages.reduce(
        (acc, p) => acc + p.findings.filter((f) => f.severity === 'MEDIUM').length,
        0,
      );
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
