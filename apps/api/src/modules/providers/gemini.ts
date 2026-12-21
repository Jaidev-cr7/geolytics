import { ApiError, GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import { getEnv } from '../../config/env.js';
import { ProviderError } from '../../lib/errors.js';
import {
  classifyModelRouting,
  type LlmProvider,
  type LlmRequest,
  type LlmResult,
  type ProviderCapabilities,
  type ProviderCitation,
} from './types.js';

/**
 * Classifies an error returned by the Google GenAI SDK / Gemini API into a typed `ProviderError`.
 */
export function classifyGeminiError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;

  const status =
    err instanceof ApiError
      ? err.status
      : typeof (err as { status?: unknown })?.status === 'number'
        ? ((err as { status: number }).status)
        : undefined;
  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Unknown Gemini error');
  const lower = rawMessage.toLowerCase();

  // Extract Retry-After hint if present in error metadata or message
  let retryAfterMs: number | undefined;
  const retryMatch = rawMessage.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s/i);
  if (retryMatch) {
    const secs = Number(retryMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      retryAfterMs = Math.max(1000, Math.round(secs * 1000));
    }
  }

  if (status === 401 || status === 403 || lower.includes('api key not valid') || lower.includes('permission_denied')) {
    return new ProviderError({
      kind: 'AUTH_FAILED',
      message: 'Google Gemini API authentication failed (check GEMINI_API_KEY)',
      retryable: false,
      httpStatus: status ?? 401,
    });
  }

  if (
    status === 429 &&
    (lower.includes('daily') ||
      lower.includes('quota') && (lower.includes('exceeded') && lower.includes('day')) ||
      lower.includes('billing') ||
      lower.includes('insufficient'))
  ) {
    return new ProviderError({
      kind: 'QUOTA_EXHAUSTED',
      message: 'Google Gemini API quota exhausted',
      retryable: false,
      httpStatus: 429,
    });
  }

  if (status === 429 || lower.includes('resource_exhausted') || lower.includes('rate limit')) {
    return new ProviderError({
      kind: 'RATE_LIMITED',
      message: 'Google Gemini API rate limit reached',
      retryable: true,
      retryAfterMs: retryAfterMs ?? 15_000,
      httpStatus: 429,
    });
  }

  if (status === 404 || lower.includes('not found') || lower.includes('not supported for generatecontent')) {
    return new ProviderError({
      kind: 'MODEL_UNAVAILABLE',
      message: `Requested Gemini/Gemma model is unavailable: ${rawMessage.slice(0, 200)}`,
      retryable: false,
      httpStatus: status ?? 404,
    });
  }

  if (status === 400 || lower.includes('invalid_argument')) {
    return new ProviderError({
      kind: 'INVALID_REQUEST',
      message: `Google Gemini API rejected request: ${rawMessage.slice(0, 240)}`,
      retryable: false,
      httpStatus: 400,
    });
  }

  if (err instanceof Error && (err.name === 'AbortError' || lower.includes('timeout') || lower.includes('timed out'))) {
    return new ProviderError({
      kind: 'TIMEOUT',
      message: `Google Gemini API request timed out: ${rawMessage.slice(0, 160)}`,
      retryable: true,
    });
  }

  if (status !== undefined && status >= 500) {
    return new ProviderError({
      kind: 'UPSTREAM_ERROR',
      message: `Google Gemini API upstream error (${status})`,
      retryable: true,
      httpStatus: status,
    });
  }

  if (lower.includes('fetch failed') || lower.includes('econnreset') || lower.includes('enotfound')) {
    return new ProviderError({
      kind: 'NETWORK',
      message: `Google Gemini API network error: ${rawMessage.slice(0, 160)}`,
      retryable: true,
    });
  }

  return new ProviderError({
    kind: 'UPSTREAM_ERROR',
    message: `Google Gemini API error: ${rawMessage.slice(0, 240)}`,
    retryable: true,
    httpStatus: status,
  });
}

function extractGroundingCitations(response: GenerateContentResponse): {
  citations: ProviderCitation[];
  groundingMetadata: Record<string, unknown> | null;
} {
  const gm = response.candidates?.[0]?.groundingMetadata;
  if (!gm) return { citations: [], groundingMetadata: null };

  const citations: ProviderCitation[] = [];
  const seen = new Set<string>();
  for (const chunk of gm.groundingChunks ?? []) {
    const uri = chunk.web?.uri;
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      citations.push({
        url: uri,
        title: chunk.web?.title,
        evidenceType: 'SEARCH_GROUNDING',
      });
    }
  }

  return {
    citations,
    groundingMetadata: JSON.parse(JSON.stringify(gm)) as Record<string, unknown>,
  };
}

export type GeminiClientFactory = (apiKey: string, timeoutMs?: number) => {
  models: {
    generateContent: (params: Record<string, unknown>) => Promise<GenerateContentResponse>;
  };
};

const defaultClientFactory: GeminiClientFactory = (apiKey, timeoutMs) =>
  new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      // Disable hidden SDK retries so BullMQ & our budget/circuit-breaker control attempts explicitly
      retryOptions: { attempts: 1 },
    },
  }) as unknown as ReturnType<GeminiClientFactory>;

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';
  readonly capabilities: ProviderCapabilities = {
    provider: 'gemini',
    surface: 'GENERATED_ANSWER',
    supportsGrounding: false, // Overridden per-model after verified capability probe
    supportsCitations: true,
    supportsSeed: true,
    supportsLocale: false,
    maxRps: 1,
    pricingModel: 'google-ai-studio-api',
  };

  private readonly clientFactory: GeminiClientFactory;

  constructor(clientFactory: GeminiClientFactory = defaultClientFactory) {
    this.clientFactory = clientFactory;
  }

  async generate(req: LlmRequest): Promise<LlmResult> {
    const env = getEnv();
    const apiKey = (req.apiKey ?? env.GEMINI_API_KEY).trim();
    if (!apiKey) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: 'GEMINI_API_KEY is not configured (neither organization BYOK nor platform key)',
        retryable: false,
      });
    }

    const requestedAt = new Date();
    const started = Date.now();
    const timeoutMs = req.timeoutMs ?? 60_000;
    const client = this.clientFactory(apiKey, timeoutMs);

    const systemMessages = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content.trim())
      .filter(Boolean);
    const systemText = systemMessages.join('\n\n');

    const conversationTurns = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

    const effectiveThinkingLevel = req.thinkingLevel ?? env.GEMINI_THINKING_LEVEL;

    const buildConfig = (inlineSystemPrompt: boolean, includeThinking: boolean): Record<string, unknown> => {
      const cfg: Record<string, unknown> = {
        temperature: req.temperature,
        maxOutputTokens: req.maxTokens,
      };
      if (req.seed !== undefined) cfg.seed = req.seed;
      if (includeThinking && effectiveThinkingLevel && effectiveThinkingLevel !== 'default') {
        cfg.thinkingConfig = { thinkingLevel: effectiveThinkingLevel };
      }
      if (systemText && !inlineSystemPrompt) {
        cfg.systemInstruction = systemText;
      }
      if (req.useGrounding) {
        cfg.tools = [{ googleSearch: {} }];
      }
      return cfg;
    };

    const buildContents = (inlineSystemPrompt: boolean) => {
      if (!inlineSystemPrompt || !systemText) return conversationTurns;
      if (conversationTurns.length === 0) {
        return [{ role: 'user', parts: [{ text: systemText }] }];
      }
      const first = conversationTurns[0]!;
      const rest = conversationTurns.slice(1);
      return [
        {
          role: 'user',
          parts: [{ text: `${systemText}\n\n${first.parts[0]?.text ?? ''}` }],
        },
        ...rest,
      ];
    };

    let systemPromptPlacement: 'system_instruction' | 'user_prefix' = 'system_instruction';
    let appliedThinkingLevel: string | null =
      effectiveThinkingLevel && effectiveThinkingLevel !== 'default' ? effectiveThinkingLevel : null;
    let response: GenerateContentResponse;

    try {
      try {
        response = await client.models.generateContent({
          model: req.model,
          contents: buildContents(false),
          config: buildConfig(false, true),
        });
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message.toLowerCase() : '';
        // Some Gemma variants on Google AI Studio reject developer/systemInstruction.
        // Fall back strictly to prefixing the user turn while preserving the exact same model.
        if (
          systemText &&
          (msg.includes('developer instruction is not enabled') ||
            msg.includes('system instruction is not enabled') ||
            msg.includes('systeminstruction'))
        ) {
          systemPromptPlacement = 'user_prefix';
          response = await client.models.generateContent({
            model: req.model,
            contents: buildContents(true),
            config: buildConfig(true, true),
          });
        } else if (
          appliedThinkingLevel &&
          (msg.includes('thinking level') || msg.includes('thinkingconfig') || msg.includes('thinking_config'))
        ) {
          // If a specific model rejects a thinkingLevel parameter, retry the EXACT SAME model
          // without thinkingConfig (never silently switch models).
          appliedThinkingLevel = null;
          response = await client.models.generateContent({
            model: req.model,
            contents: buildContents(false),
            config: buildConfig(false, false),
          });
        } else {
          throw firstErr;
        }
      }
    } catch (err) {
      throw classifyGeminiError(err);
    }

    const respondedAt = new Date();
    const candidate = response.candidates?.[0];
    const finishReason = candidate?.finishReason ? String(candidate.finishReason) : null;
    const text =
      (typeof response.text === 'string' ? response.text : '') ||
      (candidate?.content?.parts ?? [])
        .map((p) => (typeof p.text === 'string' ? p.text : ''))
        .join('')
        .trim();

    if (!text.trim() || finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT' || finishReason === 'BLOCKLIST') {
      throw new ProviderError({
        kind: 'CONTENT_FILTERED',
        message: `Google Gemini/Gemma returned empty or filtered response (${finishReason ?? 'EMPTY'})`,
        retryable: false,
      });
    }

    const servedModel = response.modelVersion?.trim() || req.model;
    const modelRouting = classifyModelRouting(req.model, response.modelVersion);
    const { citations, groundingMetadata } = extractGroundingCitations(response);

    const usageMeta = response.usageMetadata as
      | (typeof response.usageMetadata & { thoughtsTokenCount?: number })
      | undefined;
    const promptTokens = usageMeta?.promptTokenCount ?? 0;
    const rawCompletionTokens =
      (usageMeta?.candidatesTokenCount ?? 0) + (usageMeta?.thoughtsTokenCount ?? 0);
    const completionTokens =
      rawCompletionTokens > 0
        ? rawCompletionTokens
        : Math.max(0, (usageMeta?.totalTokenCount ?? 0) - promptTokens);
    const totalTokens = usageMeta?.totalTokenCount ?? promptTokens + completionTokens;

    const rawResponse = JSON.parse(
      JSON.stringify({
        responseId: response.responseId ?? null,
        modelVersion: response.modelVersion ?? null,
        candidates: response.candidates ?? [],
        usageMetadata: response.usageMetadata ?? null,
        promptFeedback: response.promptFeedback ?? null,
      }),
    ) as Record<string, unknown>;

    return {
      provider: this.name,
      apiVersion: 'v1beta',
      requestedModel: req.model,
      servedModel,
      modelRouting,
      text,
      finishReason,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens,
        costUsd: 0, // Token usage tracked explicitly; USD pricing depends on tier/plan
      },
      providerCitations: citations,
      groundingMetadata,
      rawResponse,
      latencyMs: Date.now() - started,
      requestedAt,
      respondedAt,
      providerRequestId: response.responseId ?? null,
      effectiveParams: {
        temperature: req.temperature,
        maxOutputTokens: req.maxTokens,
        seed: req.seed ?? null,
        thinkingLevel: appliedThinkingLevel,
        useGrounding: Boolean(req.useGrounding),
        systemPromptPlacement,
      },
    };
  }
}

export interface GeminiCapabilityProbeResult {
  model: string;
  probedAt: string;
  generation: {
    supported: boolean;
    servedModel?: string;
    modelRouting?: string;
    latencyMs?: number;
    promptTokens?: number;
    completionTokens?: number;
    errorKind?: string;
    errorMessage?: string;
  };
  googleSearchGrounding: {
    supported: boolean;
    returnedCitations: number;
    webSearchQueries: string[];
    errorKind?: string;
    errorMessage?: string;
  };
}

/**
 * Controlled two-request capability probe:
 * 1) Verifies direct text generation on the target model.
 * 2) Independently tests whether `tools: [{ googleSearch: {} }]` is supported and returns grounding chunks.
 */
export async function probeGeminiCapabilities(params: {
  apiKey: string;
  model: string;
  provider?: GeminiProvider;
}): Promise<GeminiCapabilityProbeResult> {
  const provider = params.provider ?? new GeminiProvider();
  const result: GeminiCapabilityProbeResult = {
    model: params.model,
    probedAt: new Date().toISOString(),
    generation: { supported: false },
    googleSearchGrounding: { supported: false, returnedCitations: 0, webSearchQueries: [] },
  };

  try {
    const gen = await provider.generate({
      model: params.model,
      messages: [
        { role: 'system', content: 'Answer in one short sentence.' },
        { role: 'user', content: 'What is HTTP status code 200?' },
      ],
      temperature: 0,
      maxTokens: 64,
      apiKey: params.apiKey,
      useGrounding: false,
    });
    result.generation = {
      supported: true,
      servedModel: gen.servedModel,
      modelRouting: gen.modelRouting,
      latencyMs: gen.latencyMs,
      promptTokens: gen.usage.promptTokens,
      completionTokens: gen.usage.completionTokens,
    };
  } catch (err) {
    const pErr = classifyGeminiError(err);
    result.generation = {
      supported: false,
      errorKind: pErr.kind,
      errorMessage: pErr.message,
    };
  }

  try {
    const grounded = await provider.generate({
      model: params.model,
      messages: [
        { role: 'user', content: 'What is the current latest Node.js LTS release version? Cite official sources.' },
      ],
      temperature: 0,
      maxTokens: 128,
      apiKey: params.apiKey,
      useGrounding: true,
    });
    const gm = grounded.groundingMetadata as { webSearchQueries?: string[] } | null | undefined;
    const queries = Array.isArray(gm?.webSearchQueries) ? gm.webSearchQueries : [];
    const hasGroundingEvidence = grounded.providerCitations.length > 0 || queries.length > 0;
    result.googleSearchGrounding = {
      supported: hasGroundingEvidence,
      returnedCitations: grounded.providerCitations.length,
      webSearchQueries: queries,
      ...(hasGroundingEvidence
        ? {}
        : {
            errorKind: 'UNSUPPORTED_OR_EMPTY',
            errorMessage: 'Model accepted request but returned no groundingChunks or webSearchQueries.',
          }),
    };
  } catch (err) {
    const pErr = classifyGeminiError(err);
    result.googleSearchGrounding = {
      supported: false,
      returnedCitations: 0,
      webSearchQueries: [],
      errorKind: pErr.kind,
      errorMessage: pErr.message,
    };
  }

  return result;
}
