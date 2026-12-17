import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, sha256Hex } from '../src/lib/crypto.js';
import { isBlockedIp, validateOutboundUrl } from '../src/lib/ssrf-guard.js';
import { hasRole } from '../src/middleware/require-role.js';
import {
  classifyAnswerFormat,
  classifySourceCategory,
  extractModelStatedUrls,
  normalizeWebUrl,
} from '../src/modules/analysis/classifiers.js';
import {
  computeBenchmarkMetrics,
  computeVisibilityTrends,
  type BrandRef,
  type FeatureObservation,
} from '../src/modules/analytics/metrics.js';
import { analyzeHtmlPage } from '../src/modules/audits/auditor.js';
import { sanitizeBriefContent } from '../src/modules/content/validator.js';
import { computeOpportunityScore } from '../src/modules/opportunities/scoring.js';
import { classifyOpenRouterError } from '../src/modules/providers/openrouter.js';
import { buildTavilyCacheKey, classifyTavilyError } from '../src/modules/providers/tavily.js';

const BRANDS: BrandRef[] = [
  { id: 'b1', name: 'AcmeCloud', kind: 'PRIMARY' },
  { id: 'b2', name: 'RivalPM', kind: 'COMPETITOR' },
];

describe('Analytics & P0 Historical Trends', () => {
  it('macro-averages prompt repetitions so repeated runs do not over-weight a prompt', () => {
    const obs: FeatureObservation[] = [
      // Prompt 1 executed 3 times (b1 always mentioned)
      { aiResponseId: 'r1', promptId: 'p1', servedModel: 'm1', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 3 } },
      { aiResponseId: 'r2', promptId: 'p1', servedModel: 'm1', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 2 } },
      { aiResponseId: 'r3', promptId: 'p1', servedModel: 'm1', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
      // Prompt 2 executed 1 time (only b2 mentioned)
      { aiResponseId: 'r4', promptId: 'p2', servedModel: 'm1', runDate: '2026-12-01', answerFormat: 'COMPARISON_TABLE', mentionedBrandIds: ['b2'], brandRanks: { b2: 1 }, mentionCounts: { b2: 1 } },
    ];

    const metrics = computeBenchmarkMetrics(obs, BRANDS, 2);
    const b1 = metrics.find((m) => m.brandId === 'b1')!;
    const b2 = metrics.find((m) => m.brandId === 'b2')!;

    // Each prompt counts equally -> 0.5 mention rate for both, 0.5 presence-based SoV
    expect(b1.mentionRate).toBe(0.5);
    expect(b2.mentionRate).toBe(0.5);
    expect(b1.shareOfVoice).toBe(0.5);
    expect(b1.insufficientData).toBe(false);
  });

  it('computes brand, competitor, and content_format historical trends', () => {
    const obs: FeatureObservation[] = [
      { aiResponseId: 'r1', promptId: 'p1', servedModel: 'm1', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1', 'b2'], brandRanks: { b1: 1, b2: 2 }, mentionCounts: { b1: 1, b2: 1 } },
      { aiResponseId: 'r2', promptId: 'p2', servedModel: 'm1', runDate: '2026-12-01', answerFormat: 'COMPARISON_TABLE', mentionedBrandIds: ['b2'], brandRanks: { b2: 1 }, mentionCounts: { b2: 1 } },
      { aiResponseId: 'r3', promptId: 'p1', servedModel: 'm1', runDate: '2026-12-02', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
    ];

    const brandTrend = computeVisibilityTrends(obs, BRANDS, { groupBy: 'brand', granularity: 'day' });
    expect(brandTrend).toHaveLength(2);
    expect(brandTrend[0]?.mentionRate).toBe(0.5);
    expect(brandTrend[1]?.mentionRate).toBe(1);

    const compTrend = computeVisibilityTrends(obs, BRANDS, { groupBy: 'competitor', granularity: 'day' });
    expect(compTrend.filter((p) => p.bucket === '2026-12-01')).toHaveLength(2);

    const fmtTrend = computeVisibilityTrends(obs, BRANDS, { groupBy: 'content_format', granularity: 'day' });
    const day1Ranked = fmtTrend.find((p) => p.bucket === '2026-12-01' && p.seriesKey === 'RANKED_LIST');
    const day1Table = fmtTrend.find((p) => p.bucket === '2026-12-01' && p.seriesKey === 'COMPARISON_TABLE');
    expect(day1Ranked?.mentionRate).toBe(1);
    expect(day1Table?.mentionRate).toBe(0);
  });
});

describe('Opportunity Scoring', () => {
  it('increases monotonically with visibility gap and sums breakdown cleanly', () => {
    const lowGap = computeOpportunityScore({
      brandMentionRate: 0.4,
      maxCompetitorMentionRate: 0.6,
      competitorsAboveHalfCount: 1,
      totalCompetitors: 2,
      businessRelevance: 4,
      monitoredResponseCount: 6,
      modelsAgreeing: 1,
      totalModels: 1,
    });
    const highGap = computeOpportunityScore({
      brandMentionRate: 0.0,
      maxCompetitorMentionRate: 1.0,
      competitorsAboveHalfCount: 2,
      totalCompetitors: 2,
      businessRelevance: 5,
      monitoredResponseCount: 6,
      modelsAgreeing: 1,
      totalModels: 1,
    });
    expect(highGap.score).toBeGreaterThan(lowGap.score);
    const sum =
      highGap.breakdown.G_visibilityGap.contribution +
      highGap.breakdown.C_competitorBreadth.contribution +
      highGap.breakdown.V_businessRelevance.contribution +
      highGap.breakdown.K_contentCoverageGap.contribution +
      highGap.breakdown.E_monitoredFrequency.contribution;
    expect(Math.abs(sum - highGap.score)).toBeLessThan(0.1);
  });
});

describe('Content Studio Validator', () => {
  it('strips hallucinated URLs not present in the evidence pack', () => {
    const evidencePack = {
      promptText: 'Best PM tools',
      brandName: 'AcmeCloud',
      competitorsMentioned: ['RivalPM'],
      benchmarkExcerpts: [],
      sources: [
        {
          sourceId: 'S1',
          url: 'https://www.g2.com/categories/project-management',
          title: 'G2',
          domain: 'g2.com',
          evidenceType: 'WEB_SEARCH' as const,
        },
      ],
    };

    const res = sanitizeBriefContent(
      {
        goal: 'Cite https://www.g2.com/categories/project-management and https://fake-hallucinated.example/study',
        referencedSourceIds: ['S1', 'S99'],
      },
      evidencePack,
    );

    expect(String(res.content.goal)).toContain('https://www.g2.com/categories/project-management');
    expect(String(res.content.goal)).not.toContain('fake-hallucinated.example');
    expect(res.validationWarnings.length).toBe(2);
  });
});

describe('SSRF Guard & Basic Website Auditor', () => {
  it('blocks private, loopback, metadata, and IPv6 local addresses', async () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
    expect(isBlockedIp('10.0.0.1')).toBe(true);
    expect(isBlockedIp('172.16.5.1')).toBe(true);
    expect(isBlockedIp('192.168.1.1')).toBe(true);
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('93.184.216.34')).toBe(false);

    await expect(validateOutboundUrl('http://169.254.169.254/latest', ['example.com'])).rejects.toThrow();
    await expect(validateOutboundUrl('http://2130706433/', ['example.com'])).rejects.toThrow();
    await expect(validateOutboundUrl('https://evil.com/', ['example.com'])).rejects.toThrow();
    await expect(
      validateOutboundUrl('https://example.com/', ['example.com'], {
        resolveFn: async () => ['127.0.0.1'],
      }),
    ).rejects.toThrow();
  });

  it('analyzes HTML pages and detects missing metadata and valid JSON-LD', () => {
    const html = `
      <html lang="en">
        <head>
          <title>AcmeCloud Enterprise Project Management</title>
          <meta name="description" content="AcmeCloud helps distributed teams manage workflows, reporting, and enterprise security." />
          <link rel="canonical" href="https://acmecloud.example.com/" />
          <script type="application/ld+json">{"@type":"Organization","name":"AcmeCloud","dateModified":"2026-11-01"}</script>
        </head>
        <body>
          <h1>AcmeCloud Platform</h1>
          <p>${'AcmeCloud workflow reporting '.repeat(120)}</p>
          <a href="/pricing">Pricing</a>
        </body>
      </html>
    `;
    const page = analyzeHtmlPage({
      url: 'https://acmecloud.example.com/',
      statusCode: 200,
      contentType: 'text/html',
      depth: 0,
      html,
      lastModifiedHeader: null,
      brandName: 'AcmeCloud',
      allowedHost: 'acmecloud.example.com',
    });
    expect(page.jsonldTypes).toContain('Organization');
    expect(page.h1Count).toBe(1);
    expect(page.internalLinksOut).toBe(1);
    expect(page.findings.some((f) => f.severity === 'HIGH')).toBe(false);
  });
});

describe('Providers, Classifiers, Crypto & RBAC', () => {
  it('classifies OpenRouter and Tavily errors accurately', () => {
    expect(classifyOpenRouterError(429, 'free-models-per-day exceeded', null).kind).toBe('QUOTA_EXHAUSTED');
    expect(classifyOpenRouterError(429, 'rate limit', '10').retryable).toBe(true);
    expect(classifyOpenRouterError(404, 'no endpoints found', null).kind).toBe('MODEL_UNAVAILABLE');
    expect(classifyTavilyError(432, 'credit limit').kind).toBe('QUOTA_EXHAUSTED');
    expect(buildTavilyCacheKey({ query: 'Best  Tools', maxResults: 10, depth: 'basic' })).toBe(
      buildTavilyCacheKey({ query: 'best tools', maxResults: 10, depth: 'basic' }),
    );
  });

  it('classifies answer formats, source categories, and extracts model-stated URLs', () => {
    expect(classifyAnswerFormat('1. RivalPM\n2. AcmeCloud')).toBe('RANKED_LIST');
    expect(classifyAnswerFormat('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe('COMPARISON_TABLE');
    expect(classifySourceCategory('https://www.g2.com/categories/pm', 'g2.com', 'Best PM')).toBe('REVIEW_PLATFORM');
    const urls = extractModelStatedUrls('See https://www.g2.com/categories/pm for reviews.');
    expect(urls).toHaveLength(1);
    expect(urls[0]?.domain).toBe('g2.com');
    const norm = normalizeWebUrl('https://example.com/page?utm_source=x&id=5#top');
    expect(norm.urlNormalized).toBe('https://example.com/page?id=5');
  });

  it('encrypts/decrypts secrets with AES-256-GCM and detects tampering', () => {
    const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const enc = encryptSecret('sk-or-v1-secret', key);
    expect(decryptSecret(enc, key)).toBe('sk-or-v1-secret');
    expect(() => decryptSecret({ ...enc, ciphertext: 'AAAA' }, key)).toThrow();
    expect(sha256Hex('abc')).toHaveLength(64);
  });

  it('enforces RBAC role hierarchy', () => {
    expect(hasRole('ADMIN', 'ANALYST')).toBe(true);
    expect(hasRole('ANALYST', 'ADMIN')).toBe(false);
    expect(hasRole('VIEWER', 'ANALYST')).toBe(false);
    expect(hasRole('VIEWER', 'VIEWER')).toBe(true);
  });
});
