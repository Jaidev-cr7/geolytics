import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EvidenceBadge, SampleSize } from './EvidenceBadge';

describe('EvidenceBadge & SampleSize', () => {
  it('renders distinct evidence labels for LLM benchmarks and Tavily web search', () => {
    render(
      <div>
        <EvidenceBadge type="LLM_BENCHMARK" model="llama-3.3:free" />
        <EvidenceBadge type="WEB_SEARCH" />
        <EvidenceBadge type="MODEL_STATED_URL" />
      </div>,
    );
    expect(screen.getByText('LLM Benchmark')).toBeInTheDocument();
    expect(screen.getByText('Web Search · Tavily')).toBeInTheDocument();
    expect(screen.getByText('Model-Stated URL')).toBeInTheDocument();
  });

  it('renders insufficient data warning when n is below threshold', () => {
    render(<SampleSize n={2} min={5} unit="prompts" />);
    expect(screen.getByText(/insufficient data; min 5/i)).toBeInTheDocument();
  });
});
