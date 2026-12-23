import { z } from 'zod';
import {
  ALIAS_TYPES,
  ANNOTATION_PURPOSES,
  AUDIT_TARGET_KINDS,
  BRAND_KINDS,
  BYOK_PROVIDERS,
  OPPORTUNITY_STATUSES,
  ORG_ROLES,
  RENDER_MODES,
  SEARCH_INTENTS,
  SEARCH_PROVIDER_KEYS,
  SENTIMENT_LABELS,
  THINKING_LEVELS,
} from './enums.js';

/** Reusable bounded text helpers */
const trimmedString = (min: number, max: number) =>
  z.string().trim().min(min).max(max);

export const registerSchema = z.object({
  name: trimmedString(2, 100),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
  organizationName: trimmedString(2, 100),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(1).max(128),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset token').max(256),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
});

export const createOrgSchema = z.object({
  name: trimmedString(2, 100),
});

export const updateMemberRoleSchema = z.object({
  role: z.enum(ORG_ROLES),
});

export const createBrandSchema = z.object({
  kind: z.enum(BRAND_KINDS).default('PRIMARY'),
  primaryBrandId: z.string().uuid().nullable().optional(),
  name: trimmedString(1, 120),
  websiteUrl: z
    .string()
    .trim()
    .url()
    .max(500)
    .refine(
      (u) => u.startsWith('http://') || u.startsWith('https://'),
      'Website URL must use http or https',
    ),
  industry: trimmedString(0, 120).optional().default(''),
  description: trimmedString(0, 2000).optional().default(''),
  productsServices: z.array(trimmedString(1, 120)).max(30).optional().default([]),
  monitoringActive: z.boolean().optional().default(true),
  metadata: z.record(z.unknown()).optional().default({}),
  targetCountries: z.array(z.string().trim().length(2).toUpperCase()).max(20).optional().default(['US']),
  targetAudience: trimmedString(0, 500).optional().default(''),
});

export const updateBrandSchema = createBrandSchema.partial().omit({ kind: true });

export const createAliasSchema = z.object({
  alias: trimmedString(1, 100),
  aliasType: z.enum(ALIAS_TYPES).default('NAME'),
  caseSensitive: z.boolean().default(false),
  isAmbiguous: z.boolean().default(false),
  contextKeywords: z.array(trimmedString(1, 50)).max(20).default([]),
});

export const createTopicSchema = z.object({
  name: trimmedString(1, 100),
  description: trimmedString(0, 500).optional().default(''),
});

export const createPersonaSchema = z.object({
  name: trimmedString(1, 100),
  description: trimmedString(0, 500).optional().default(''),
  expertiseLevel: trimmedString(0, 60).optional().default('intermediate'),
  goals: trimmedString(0, 500).optional().default(''),
});

export const createPromptSchema = z.object({
  text: trimmedString(5, 1000),
  topicId: z.string().uuid().nullable().optional(),
  personaId: z.string().uuid().nullable().optional(),
  targetBrandId: z.string().uuid().nullable().optional(),
  intent: z.enum(SEARCH_INTENTS).nullable().optional(),
  country: z.string().trim().length(2).toUpperCase().default('US'),
  language: z.string().trim().min(2).max(10).default('en'),
  businessRelevance: z.number().int().min(1).max(5).default(3),
  personaInjection: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export const updatePromptSchema = createPromptSchema.partial();

export const createRunSchema = z
  .object({
    promptIds: z.array(z.string().uuid()).min(1).max(100),
    modelIds: z.array(z.string().uuid()).min(0).max(5),
    repetitions: z.number().int().min(1).max(5).default(3),
    includeSearch: z.boolean().default(true),
    searchProviders: z.array(z.enum(SEARCH_PROVIDER_KEYS)).max(3).optional(),
    searchRepetitions: z.number().int().min(1).max(3).default(1),
    temperature: z.number().min(0).max(1.5).default(0.7),
    maxTokens: z.number().int().min(100).max(4000).default(1200),
    thinkingLevel: z.enum(THINKING_LEVELS).default('medium'),
    seed: z.number().int().optional(),
    useGrounding: z.boolean().default(false),
  })
  .refine((d) => d.modelIds.length > 0 || d.includeSearch, {
    message: 'At least 1 enabled LLM model or web search is required',
  });

export const updateOpportunityStatusSchema = z.object({
  status: z.enum(OPPORTUNITY_STATUSES),
  note: trimmedString(0, 1000).optional().default(''),
  dismissedReason: trimmedString(0, 500).optional(),
});

export const createBriefSchema = z.object({
  opportunityId: z.string().uuid().optional(),
  brandId: z.string().uuid().optional(),
  personaId: z.string().uuid().nullable().optional(),
  title: trimmedString(3, 200),
  generateImmediately: z.boolean().default(true),
});

export const updateBriefSchema = z.object({
  title: trimmedString(3, 200).optional(),
  content: z.record(z.unknown()).optional(),
});

export const startAuditSchema = z.object({
  brandId: z.string().uuid(),
  maxPages: z.number().int().min(1).max(25).default(25),
  targetKind: z.enum(AUDIT_TARGET_KINDS).default('OWN'),
  renderMode: z.enum(RENDER_MODES).default('STATIC'),
  baselineAuditId: z.string().uuid().optional(),
});

export const annotationExportSchema = z.object({
  targetCount: z.number().int().min(10).max(2000).default(250),
  includeSearchSnippets: z.boolean().default(false),
  purpose: z.enum(ANNOTATION_PURPOSES).default('GOLD_EVALUATION'),
  seed: z.number().int().optional(),
});

export const createAnnotationTasksSchema = z.object({
  purpose: z.enum(ANNOTATION_PURPOSES).default('GOLD_EVALUATION'),
  targetCount: z.number().int().min(5).max(500).default(250),
  includeSearchSnippets: z.boolean().default(true),
  minPerClass: z.number().int().min(0).max(100).default(25),
  seed: z.number().int().optional(),
  excludeMentionIds: z.array(z.string().uuid()).max(5000).optional(),
});

export const submitAnnotationLabelSchema = z.object({
  label: z.enum(SENTIMENT_LABELS),
  confidence: z.number().int().min(1).max(5).default(3),
  unsure: z.boolean().default(false),
  comment: trimmedString(0, 1000).optional().default(''),
});

export const adjudicateTaskSchema = z.object({
  label: z.enum(SENTIMENT_LABELS),
  rationale: trimmedString(0, 1000).optional().default(''),
});

export const createGoldSetSchema = z.object({
  name: trimmedString(2, 100),
  description: trimmedString(0, 1000).optional().default(''),
  taskIds: z.array(z.string().uuid()).optional(),
  requireDoubleReview: z.boolean().default(false),
});

export const upsertByokKeySchema = z.object({
  provider: z.enum(BYOK_PROVIDERS),
  apiKey: z.string().trim().min(8, 'API key is too short').max(512),
});

export const upsertProviderBudgetSchema = z.object({
  provider: z.enum(['GEMINI', 'OPENROUTER', 'TAVILY', 'SEARXNG']),
  operation: z.enum(['benchmark', 'generation', 'search', 'grounding']),
  period: z.enum(['DAY', 'MONTH']),
  limitUnits: z.number().int().min(0).max(1_000_000),
});

export const analyticsFilterSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  compareFrom: z.string().optional(),
  compareTo: z.string().optional(),
  provider: z.string().optional(),
  models: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : v.split(',').filter(Boolean))),
  requestedModels: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : v.split(',').filter(Boolean))),
  promptIds: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : v.split(',').filter(Boolean))),
  topicIds: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : v.split(',').filter(Boolean))),
  personaIds: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : v.split(',').filter(Boolean))),
  minPrompts: z.coerce.number().int().min(1).max(500).optional(),
  minReps: z.coerce.number().int().min(1).max(20).optional(),
  granularity: z.enum(['day', 'week']).default('day'),
  groupBy: z.enum(['brand', 'competitor', 'content_format']).default('brand'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateBrandInput = z.infer<typeof createBrandSchema>;
export type CreateAliasInput = z.infer<typeof createAliasSchema>;
export type CreatePromptInput = z.infer<typeof createPromptSchema>;
export type CreateRunInput = z.infer<typeof createRunSchema>;
export type AnalyticsFilter = z.infer<typeof analyticsFilterSchema>;
