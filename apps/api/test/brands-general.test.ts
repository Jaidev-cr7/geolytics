import { describe, expect, it } from 'vitest';
import {
  createAliasSchema,
  createBrandSchema,
  createBriefSchema,
  createPromptSchema,
  updateBrandSchema,
} from '@geolytics/shared';
import { sanitizeBriefContent, type EvidencePack } from '../src/modules/content/validator.js';

describe('General-purpose brand, competitor, prompt, and Content Studio contracts', () => {
  it('allows creating brands across arbitrary non-payment industries without enum restrictions', () => {
    const samples = [
      {
        kind: 'PRIMARY' as const,
        name: 'Linear',
        websiteUrl: 'https://linear.app',
        industry: 'Software & SaaS',
        productsServices: ['Issue Tracking', 'Cycles', 'Roadmaps'],
        targetCountries: ['US', 'GB', 'DE'],
        targetAudience: 'Product and engineering teams',
        metadata: { segment: 'B2B' },
      },
      {
        kind: 'COMPETITOR' as const,
        primaryBrandId: '11111111-1111-4111-8111-111111111111',
        name: 'Jira',
        websiteUrl: 'https://www.atlassian.com/software/jira',
        industry: 'Software & SaaS',
        productsServices: ['Jira Software', 'Jira Service Management'],
        monitoringActive: true,
      },
      {
        kind: 'PRIMARY' as const,
        name: 'Mayo Clinic',
        websiteUrl: 'https://www.mayoclinic.org',
        industry: 'Healthcare & Life Sciences',
        productsServices: ['Clinical Care', 'Telehealth'],
        targetCountries: ['US'],
      },
      {
        kind: 'COMPETITOR' as const,
        name: 'Rivian',
        websiteUrl: 'https://rivian.com',
        industry: 'Automotive & Mobility',
        productsServices: ['R1S', 'R1T', 'Commercial Delivery Van'],
        monitoringActive: false,
      },
    ];

    for (const sample of samples) {
      const parsed = createBrandSchema.safeParse(sample);
      expect(parsed.success).toBe(true);
    }
  });

  it('validates brand alias types including ambiguous aliases with context keywords', () => {
    const parsed = createAliasSchema.safeParse({
      alias: 'Apple',
      aliasType: 'NAME',
      caseSensitive: false,
      isAmbiguous: true,
      contextKeywords: ['iPhone', 'MacBook', 'iOS', 'Cupertino'],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.isAmbiguous).toBe(true);
      expect(parsed.data.contextKeywords).toHaveLength(4);
    }
  });

  it('allows partial brand updates including pausing monitoring and editing products/services', () => {
    const parsed = updateBrandSchema.safeParse({
      industry: 'Education & EdTech',
      productsServices: ['Interactive Courses', 'Enterprise LMS'],
      monitoringActive: false,
    });
    expect(parsed.success).toBe(true);
  });

  it('supports associating prompts with arbitrary brand IDs', () => {
    const parsed = createPromptSchema.safeParse({
      text: 'Compare Linear and Jira on workflow speed and developer experience.',
      targetBrandId: '11111111-1111-4111-8111-111111111111',
      country: 'US',
      language: 'en',
      businessRelevance: 5,
    });
    expect(parsed.success).toBe(true);
  });

  it('preserves brandMetadata in Content Studio EvidencePack while stripping unverified URLs', () => {
    const briefInput = createBriefSchema.safeParse({
      brandId: '11111111-1111-4111-8111-111111111111',
      title: 'Developer workflow comparison guide',
      generateImmediately: false,
    });
    expect(briefInput.success).toBe(true);

    const evidencePack: EvidencePack = {
      promptText: 'Which issue tracker has the fastest keyboard-first workflow?',
      brandName: 'Linear',
      brandMetadata: {
        brandId: '11111111-1111-4111-8111-111111111111',
        industry: 'Software & SaaS',
        websiteUrl: 'https://linear.app',
        productsServices: ['Issue Tracking', 'Roadmaps'],
        targetAudience: 'Engineering leaders',
      },
      competitorsMentioned: ['Jira', 'Shortcut'],
      benchmarkExcerpts: [],
      sources: [
        {
          sourceId: 'S1',
          url: 'https://linear.app/docs',
          title: 'Linear Docs',
          domain: 'linear.app',
          evidenceType: 'WEB_SEARCH',
        },
      ],
    };

    const sanitized = sanitizeBriefContent(
      {
        goal: 'Compare Linear against Jira using https://linear.app/docs and https://fabricated.example.com/fake',
        referencedSourceIds: ['S1', 'S99'],
      },
      evidencePack,
    );

    expect(String(sanitized.content.goal)).toContain('https://linear.app/docs');
    expect(String(sanitized.content.goal)).not.toContain('https://fabricated.example.com/fake');
    expect(sanitized.validationWarnings.length).toBe(2);
    expect(sanitized.content.resolvedReferences).toHaveLength(1);
  });
});
