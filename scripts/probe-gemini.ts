#!/usr/bin/env tsx
/**
 * Standalone controlled 2-request capability probe for the Google Gemini / Gemma API.
 *
 * Usage:
 *   GEMINI_API_KEY=... GEMINI_MODEL=gemma-4-26b-a4b-it npx tsx scripts/probe-gemini.ts
 *   GEMINI_API_KEY=... npx tsx scripts/probe-gemini.ts --model gemma-4-26b-a4b-it
 *
 * Never prints API keys or secrets. Outputs structured JSON verification results.
 */

import { probeGeminiCapabilities } from '../apps/api/src/modules/providers/gemini.js';

function parseModelArg(argv: string[]): string | undefined {
  const idx = argv.indexOf('--model');
  if (idx !== -1 && argv[idx + 1]?.trim()) {
    return argv[idx + 1]!.trim();
  }
  const eqArg = argv.find((a) => a.startsWith('--model='));
  if (eqArg) {
    const val = eqArg.slice('--model='.length).trim();
    if (val) return val;
  }
  return undefined;
}

async function main(): Promise<void> {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  const model = parseModelArg(process.argv.slice(2)) ?? (process.env.GEMINI_MODEL ?? 'gemma-4-26b-a4b-it').trim();

  if (!apiKey) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: 'GEMINI_API_KEY environment variable is required to run the capability probe.',
          model,
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  const probe = await probeGeminiCapabilities({ apiKey, model });

  const output = {
    ok: probe.generation.supported,
    provider: 'gemini',
    model: probe.model,
    probedAt: probe.probedAt,
    generation: probe.generation,
    googleSearchGrounding: probe.googleSearchGrounding,
  };

  console.log(JSON.stringify(output, null, 2));
  process.exit(probe.generation.supported ? 0 : 1);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: message,
      },
      null,
      2,
    ),
  );
  process.exit(1);
});
