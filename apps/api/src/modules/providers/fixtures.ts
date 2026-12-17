import { ProviderError } from '../../lib/errors.js';
import type { LlmProvider, LlmRequest, LlmResult, SearchProvider, SearchRequest, SearchResult } from './types.js';

/**
 * Deterministic offline LLM provider for `PROVIDER_MODE=fixture` and automated tests.
 * Never makes external network calls and never consumes OpenRouter quota.
 */
export class FixtureLlmProvider implements LlmProvider {
  readonly name = 'fixture-openrouter';

  async generate(req: LlmRequest): Promise<LlmResult> {
    if (req.model === 'fixture/rate-limited') {
      throw new ProviderError({
        kind: 'RATE_LIMITED',
        message: 'Simulated 429 rate limit',
        retryable: true,
        retryAfterMs: 1000,
        httpStatus: 429,
      });
    }
    if (req.model === 'fixture/quota-exhausted') {
      throw new ProviderError({
        kind: 'QUOTA_EXHAUSTED',
        message: 'Simulated daily free quota exhausted',
        retryable: false,
        httpStatus: 429,
      });
    }
    if (req.model === 'fixture/unavailable') {
      throw new ProviderError({
        kind: 'MODEL_UNAVAILABLE',
        message: 'Simulated unavailable model',
        retryable: false,
        httpStatus: 404,
      });
    }

    const userText = req.messages.find((m) => m.role === 'user')?.content ?? '';
    const lower = userText.toLowerCase();

    // Content brief generation fixture (strict JSON matching schema)
    if (lower.includes('evidence_pack') || lower.includes('content brief')) {
      const briefJson = JSON.stringify({
        goal: 'Close the visibility gap by publishing a comprehensive, structured comparison guide.',
        targetAudience: 'Evaluation-stage SaaS buyers comparing top tools.',
        recommendedFormat: 'COMPARISON_TABLE',
        keyQuestions: [
          'How do pricing tiers compare across leading platforms?',
          'Which integrations and security certifications are included?',
        ],
        outline: [
          { heading: 'Executive Summary', bullets: ['Core criteria', 'Quick comparison table'] },
          { heading: 'Feature & Pricing Breakdown', bullets: ['Transparent pricing', 'Reporting capabilities'] },
          { heading: 'Frequently Asked Questions', bullets: ['Migration effort', 'Support SLAs'] },
        ],
        entitiesToCover: ['Pricing', 'Reporting', 'Integrations', 'Security'],
        faqSuggestions: [
          { question: 'How fast is onboarding?', answer: 'Document typical onboarding timeline with real steps.' },
        ],
        referencedSourceIds: ['S1'],
      });
      return {
        text: briefJson,
        servedModel: req.model,
        finishReason: 'stop',
        usage: { promptTokens: 210, completionTokens: 165, totalTokens: 375, costUsd: 0 },
        providerCitations: [],
        rawResponse: { fixture: true, model: req.model },
        latencyMs: 42,
        providerRequestId: 'fixture-brief-1',
      };
    }

    // Benchmark answer fixtures with varied formats
    let text: string;
    if (lower.includes('vs') || lower.includes('compare')) {
      text = [
        '| Tool | Pricing | Strengths |',
        '| --- | --- | --- |',
        '| RivalPM | Affordable starter tier | Strong automation and fast onboarding |',
        '| AcmeCloud | Pricier enterprise plan | Excellent reporting features, though learning curve is steeper |',
        '',
        'Overall, RivalPM is widely praised for ease of use, while AcmeCloud stands out for enterprise analytics.',
      ].join('\n');
    } else if (lower.includes('alternative') || lower.includes('gap')) {
      text = [
        'Top alternatives to consider:',
        '1. RivalPM — great pricing and intuitive workflows for distributed teams.',
        '2. Asana — strong project tracking and integrations.',
        '3. Linear — fast issue tracking for engineering teams.',
        '',
        'You can read independent reviews at https://www.g2.com/categories/project-management.',
      ].join('\n');
    } else {
      text = [
        'Here are the top cloud project management platforms for remote teams:',
        '1. RivalPM — known for reliable uptime, intuitive UX, and affordable pricing.',
        '2. AcmeCloud — offers excellent reporting and strong integrations, though pricing is slightly expensive for small teams.',
        '3. Notion — flexible documentation and lightweight task tracking.',
        '',
        'Further reading: https://www.g2.com/categories/project-management',
      ].join('\n');
    }

    return {
      text,
      servedModel: req.model,
      finishReason: 'stop',
      usage: { promptTokens: 90, completionTokens: 110, totalTokens: 200, costUsd: 0 },
      providerCitations: [],
      rawResponse: { fixture: true, model: req.model },
      latencyMs: 35,
      providerRequestId: `fixture-${Date.now()}`,
    };
  }
}

/**
 * Deterministic offline Tavily search provider for `PROVIDER_MODE=fixture`.
 */
export class FixtureSearchProvider implements SearchProvider {
  readonly name = 'fixture-tavily';

  async search(req: SearchRequest): Promise<SearchResult> {
    if (req.query.includes('__FAIL_TAVILY__')) {
      throw new ProviderError({
        kind: 'UPSTREAM_ERROR',
        message: 'Simulated Tavily failure',
        retryable: false,
        httpStatus: 500,
      });
    }

    return {
      results: [
        {
          url: 'https://www.g2.com/categories/project-management',
          title: 'Best Project Management Software 2026 | G2 Reviews',
          snippet: 'Compare RivalPM, AcmeCloud, and other leading project management tools based on verified user reviews.',
          score: 0.94,
          rank: 1,
          publishedDate: '2026-11-15',
        },
        {
          url: 'https://www.reddit.com/r/SaaS/comments/best_pm_tools',
          title: 'Best project management tools for remote teams? : r/SaaS',
          snippet: 'Our team switched to RivalPM for lower pricing, though AcmeCloud had stronger reporting.',
          score: 0.88,
          rank: 2,
          publishedDate: '2026-10-20',
        },
        {
          url: 'https://rivalpm.example.com/blog/remote-team-guide',
          title: 'Complete Guide to Remote Project Management — RivalPM',
          snippet: 'How distributed teams streamline workflows with RivalPM.',
          score: 0.81,
          rank: 3,
          publishedDate: '2026-11-01',
        },
      ],
      raw: { fixture: true, query: req.query },
      latencyMs: 28,
      creditsUsed: 1,
      cacheHit: false,
    };
  }
}
