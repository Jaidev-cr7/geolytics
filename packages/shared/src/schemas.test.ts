import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_METADATA,
  EVIDENCE_TYPES,
  createBrandSchema,
  createRunSchema,
  registerSchema,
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
