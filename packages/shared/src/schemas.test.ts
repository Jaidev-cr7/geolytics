import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_METADATA,
  EVIDENCE_TYPES,
  createBrandSchema,
  createBriefSchema,
  createPromptSchema,
  createRunSchema,
  registerSchema,
  updateBrandSchema,
} from './index.js';

describe('@geolytics/shared', () => {
  it('provides metadata for every evidence type', () => {
    for (const type of EVIDENCE_TYPES) {
      expect(EVIDENCE_METADATA[type]).toBeDefined();
      expect(EVIDENCE_METADATA[type].label.length).toBeGreaterThan(0);
    }
  });

  it('rejects weak passwords on register', () => {
    const res = registerSchema.safeParse({
      name: 'Alice',
      email: 'alice@example.com',
      password: 'short',
      organizationName: 'Acme',
    });
    expect(res.success).toBe(false);
  });

  it('rejects non-http(s) brand URLs', () => {
    const res = createBrandSchema.safeParse({
      name: 'Acme',
      websiteUrl: 'javascript:alert(1)',
    });
    expect(res.success).toBe(false);
  });

  it('accepts arbitrary industry-agnostic brands with products, monitoring status, and metadata', () => {
    const industries = [
      'Healthcare & Life Sciences',
      'Automotive & Mobility',
      'Cloud & Developer Tools',
      'E-Commerce & Retail',
      '',
    ];
    for (const industry of industries) {
      const res = createBrandSchema.safeParse({
        kind: 'PRIMARY',
        name: 'Nova Health Systems',
        websiteUrl: 'https://novahealth.example.com',
        industry,
        description: 'Regional diagnostics and telehealth network',
        productsServices: ['Telehealth Portal', 'Lab Diagnostics', 'Patient App'],
        monitoringActive: true,
        metadata: { regionTier: 'global', b2b: true },
        targetCountries: ['US', 'GB'],
        targetAudience: 'Hospital administrators and patients',
      });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.productsServices).toHaveLength(3);
        expect(res.data.monitoringActive).toBe(true);
      }
    }
  });

  it('supports updating brand monitoringActive, productsServices, and competitor primaryBrandId', () => {
    const res = updateBrandSchema.safeParse({
      monitoringActive: false,
      productsServices: ['EV Fleet Platform', 'Charging Network'],
      primaryBrandId: '11111111-1111-4111-8111-111111111111',
    });
    expect(res.success).toBe(true);
  });

  it('supports associating prompts and content briefs with arbitrary target brands', () => {
    const promptRes = createPromptSchema.safeParse({
      text: 'Which hospital telehealth platforms have the best patient reviews?',
      targetBrandId: '11111111-1111-4111-8111-111111111111',
      country: 'US',
      language: 'en',
    });
    expect(promptRes.success).toBe(true);

    const briefRes = createBriefSchema.safeParse({
      title: 'Telehealth reliability and patient onboarding guide',
      brandId: '11111111-1111-4111-8111-111111111111',
      generateImmediately: false,
    });
    expect(briefRes.success).toBe(true);
  });

  it('allows single-model benchmark runs', () => {
    const res = createRunSchema.safeParse({
      promptIds: ['11111111-1111-4111-8111-111111111111'],
      modelIds: ['22222222-2222-4222-8222-222222222222'],
      repetitions: 1,
      includeSearch: true,
    });
    expect(res.success).toBe(true);
  });
});
