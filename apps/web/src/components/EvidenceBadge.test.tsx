import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  ChangeStatusBadge,
  EvidenceBadge,
  EvidenceStrip,
  ModelRoutingBadge,
  SampleSize,
} from './EvidenceBadge';

describe('EvidenceBadge, SampleSize & Provenance Components', () => {
  it('renders distinct evidence labels for LLM benchmarks, search grounding, provider citations, and web search', () => {
    render(
      <div>
        <EvidenceBadge type="LLM_BENCHMARK" model="gemma-4-26b-a4b-it" />
        <EvidenceBadge type="SEARCH_GROUNDING" />
        <EvidenceBadge type="PROVIDER_CITATION" />
        <EvidenceBadge type="WEB_SEARCH" />
        <EvidenceBadge type="MODEL_STATED_URL" />
      </div>,
    );
    expect(screen.getByText('LLM Benchmark')).toBeInTheDocument();
    expect(screen.getByText('Search Grounding')).toBeInTheDocument();
    expect(screen.getByText('Provider Citation')).toBeInTheDocument();
    expect(screen.getByText('Web Search')).toBeInTheDocument();
    expect(screen.getByText('Model-Stated URL')).toBeInTheDocument();
  });

  it('renders insufficient data warning when n is below threshold', () => {
    render(<SampleSize n={2} min={5} unit="prompts" />);
    expect(screen.getByText(/insufficient data; min 5/i)).toBeInTheDocument();
  });

  it('does not render insufficient data warning when n meets threshold', () => {
    render(<SampleSize n={10} min={5} unit="prompts" />);
    expect(screen.getByText(/n=10 prompts/i)).toBeInTheDocument();
    expect(screen.queryByText(/insufficient data/i)).not.toBeInTheDocument();
  });

  it('renders green upward arrow only for SUPPORTED positive changes and never for INCONCLUSIVE or INSUFFICIENT_EVIDENCE', () => {
    const { rerender } = render(<ChangeStatusBadge status="SUPPORTED" delta={0.12} ciLower={0.04} ciUpper={0.2} />);
    expect(screen.getByLabelText('Supported increase')).toBeInTheDocument();
    expect(screen.getByText('+12.0 pp')).toBeInTheDocument();

    rerender(<ChangeStatusBadge status="INCONCLUSIVE" delta={0.08} ciLower={-0.02} ciUpper={0.18} />);
    expect(screen.queryByLabelText('Supported increase')).not.toBeInTheDocument();
    expect(screen.getByText('Inconclusive')).toBeInTheDocument();

    rerender(<ChangeStatusBadge status="INSUFFICIENT_EVIDENCE" delta={0.15} />);
    expect(screen.queryByLabelText('Supported increase')).not.toBeInTheDocument();
    expect(screen.getByText('Insufficient evidence')).toBeInTheDocument();
  });

  it('renders EvidenceStrip with counts, providers, models, routing mismatches, and API disclaimer', () => {
    render(
      <EvidenceStrip
        evidence={{
          promptCount: 12,
          successfulReps: 34,
          failedReps: 2,
          providers: ['gemini', 'openrouter'],
          servedModels: ['gemma-4-26b-a4b-it'],
          routingMismatches: 1,
          minPromptsRequired: 5,
        }}
      />,
    );
    expect(screen.getByText(/n=12 prompts/i)).toBeInTheDocument();
    expect(screen.getByText(/34 ok/i)).toBeInTheDocument();
    expect(screen.getByText(/2 failed/i)).toBeInTheDocument();
    expect(screen.getByText(/gemini, openrouter/i)).toBeInTheDocument();
    expect(screen.getByText(/1 routing mismatch/i)).toBeInTheDocument();
    expect(screen.getByText(/Measured via provider API; not consumer AI apps/i)).toBeInTheDocument();
  });

  it('flags requested vs served model routing mismatches', () => {
    render(
      <div>
        <ModelRoutingBadge routing="MISMATCH" requestedModel="gemma-4-26b-a4b-it" servedModel="other-model" />
        <ModelRoutingBadge routing="MATCH" requestedModel="gemma-4-26b-a4b-it" servedModel="gemma-4-26b-a4b-it" />
      </div>,
    );
    expect(screen.getByText('Routing mismatch')).toBeInTheDocument();
    expect(screen.getByText('Exact match')).toBeInTheDocument();
  });
});
