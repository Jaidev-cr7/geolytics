import type { ReactNode } from 'react';

export const CHART_COLORS = {
  lime: '#DFFF4F',
  purple: '#8E44AD',
  purpleDeep: '#783A91',
  magenta: '#C84BC0',
  magentaDeep: '#A3339B',
  lavender: '#B0A7B8',
  cyan: '#5CE1E6',
  coral: '#FF6B81',
  positive: '#C8F560',
  negative: '#FF6B81',
  neutral: '#9E93AD',
  mixed: '#C084FC',
} as const;

export const CHART_SERIES_PALETTE = [
  CHART_COLORS.lime,
  CHART_COLORS.magenta,
  CHART_COLORS.purple,
  CHART_COLORS.cyan,
  CHART_COLORS.coral,
  '#E0B0FF',
] as const;

export const CHART_GRID_STROKE = 'rgba(230, 210, 245, 0.08)';
export const CHART_AXIS_TICK = { fill: '#9A8FA6', fontSize: 11 };
export const CHART_AXIS_LINE = { stroke: 'rgba(230, 210, 245, 0.12)' };

export const CHART_TOOLTIP_STYLE = {
  backgroundColor: 'rgba(24, 16, 33, 0.92)',
  backdropFilter: 'blur(16px)',
  border: '1px solid rgba(230, 210, 245, 0.2)',
  borderRadius: '12px',
  boxShadow: '0 16px 36px -8px rgba(4, 2, 10, 0.85)',
  fontSize: '12px',
  color: '#F5F1F7',
  padding: '10px 14px',
} as const;

export const SENTIMENT_BAR_CLASS: Record<string, string> = {
  POSITIVE: 'bg-gradient-to-r from-[#A3E635] to-[#DFFF4F]',
  NEGATIVE: 'bg-gradient-to-r from-[#F43F5E] to-[#FF6B81]',
  NEUTRAL: 'bg-[#8F849E]',
  MIXED: 'bg-gradient-to-r from-[#783A91] to-[#C084FC]',
};

export const SENTIMENT_PILL_CLASS: Record<string, string> = {
  POSITIVE: 'border-[#C8F560]/35 bg-[#C8F560]/12 text-[#D9FA84]',
  NEGATIVE: 'border-[#FF6B81]/35 bg-[#FF6B81]/12 text-[#FF8FA0]',
  NEUTRAL: 'border-[#E6D2F5]/18 bg-[#2A1F36]/60 text-[#B0A7B8]',
  MIXED: 'border-[#C084FC]/35 bg-[#A3339B]/20 text-[#E0B3FF]',
};

export function AtmosphericBackground() {
  return <div className="geo-atmosphere" aria-hidden="true" />;
}

export function GlassPanel({
  children,
  variant = 'default',
  interactive = false,
  className = '',
}: {
  children: ReactNode;
  variant?: 'default' | 'elevated' | 'subtle' | 'lime-accent';
  interactive?: boolean;
  className?: string;
}) {
  const variantClass =
    variant === 'elevated'
      ? 'glass-elevated'
      : variant === 'subtle'
        ? 'glass-subtle'
        : variant === 'lime-accent'
          ? 'glass-elevated border-[#DFFF4F]/25'
          : 'glass-panel';

  return (
    <div
      className={`rounded-2xl ${variantClass} ${interactive ? 'glass-interactive' : ''} ${className}`}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  badges,
  actions,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  badges?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-[rgba(230,210,245,0.11)] pb-5 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0 max-w-3xl">
        {eyebrow && (
          <div className="mb-1.5 inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#DFFF4F]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#DFFF4F]" aria-hidden="true" />
            <span>{eyebrow}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-2xl font-bold tracking-[-0.025em] text-[#F5F1F7] sm:text-[26px]">
            {title}
          </h1>
          {badges}
        </div>
        {subtitle && (
          <p className="mt-1.5 text-xs leading-relaxed text-[#B0A7B8] sm:text-[13px]">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
}

export function MetricCard({
  label,
  value,
  subtitle,
  meta,
  badge,
  accent = 'default',
  className = '',
}: {
  label: string;
  value: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  badge?: ReactNode;
  accent?: 'lime' | 'purple' | 'magenta' | 'cyan' | 'default';
  className?: string;
}) {
  const isHero = accent === 'lime';
  const valueColor =
    accent === 'lime'
      ? 'text-[#DFFF4F]'
      : accent === 'purple'
        ? 'text-[#E0B3FF]'
        : accent === 'magenta'
          ? 'text-[#F09CEB]'
          : accent === 'cyan'
            ? 'text-[#7BE3F6]'
            : 'text-[#F5F1F7]';

  return (
    <GlassPanel
      variant={isHero ? 'elevated' : 'default'}
      interactive
      className={`relative overflow-hidden p-5 ${isHero ? 'border-[#DFFF4F]/22' : ''} ${className}`}
    >
      {isHero && (
        <div
          className="pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full bg-[#DFFF4F]/10 blur-2xl"
          aria-hidden="true"
        />
      )}
      <div className="relative flex items-start justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[#81778B]">
          {label}
        </span>
        {badge}
      </div>
      <div className="relative mt-3 flex items-baseline justify-between gap-2">
        <div className={`font-display text-3xl font-bold tracking-[-0.03em] tabular-nums ${valueColor}`}>
          {value}
        </div>
      </div>
      {subtitle && (
        <div className="relative mt-2 font-mono text-[11px] text-[#B0A7B8] tabular-nums">{subtitle}</div>
      )}
      {meta && <div className="relative mt-2 text-[11px] text-[#81778B]">{meta}</div>}
    </GlassPanel>
  );
}

export function LoadingSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-4 py-2" aria-busy="true" aria-label="Loading">
      <div className="h-8 w-56 rounded-xl geo-skeleton" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="glass-panel h-32 rounded-2xl p-5">
            <div className="h-3 w-24 rounded geo-skeleton" />
            <div className="mt-4 h-8 w-28 rounded-lg geo-skeleton" />
            <div className="mt-3 h-3 w-40 rounded geo-skeleton" />
          </div>
        ))}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="glass-panel h-24 rounded-2xl p-5">
          <div className="h-4 w-48 rounded geo-skeleton" />
          <div className="mt-3 h-3 w-full max-w-xl rounded geo-skeleton" />
        </div>
      ))}
    </div>
  );
}

export const INDUSTRY_SUGGESTIONS = [
  'Technology & SaaS',
  'Cloud & Developer Tools',
  'Banking & Financial Services',
  'Payments & FinTech',
  'E-Commerce & Retail',
  'Healthcare & Life Sciences',
  'Cybersecurity',
  'Automotive & Mobility',
  'Airlines & Travel',
  'Hotels & Hospitality',
  'Education & EdTech',
  'Logistics & Supply Chain',
  'Media & Entertainment',
  'Telecommunications',
  'Consumer Goods & Food',
  'Energy & Utilities',
  'Insurance',
  'Real Estate',
  'HR & Productivity',
  'Marketing & Advertising',
] as const;

const PAYMENT_INDUSTRY_RE = /payment|fintech|gateway|upi|checkout|merchant/i;

export function SentimentScopeNotice({
  model,
  industry,
  className = '',
}: {
  model?: { name: string; version: string; kind?: string } | null;
  industry?: string | null;
  className?: string;
}) {
  if (!model) return null;
  const ver = model.version.replace(/^v/i, '');
  const isV3General = ver.startsWith('3.');
  const isV1PaymentTrained =
    ver.startsWith('1.') ||
    (!isV3General && model.name.toLowerCase().includes('geolytics-aspect-sentiment'));
  const isPaymentIndustry = Boolean(industry && PAYMENT_INDUSTRY_RE.test(industry));
  if (!isV3General && !isV1PaymentTrained) return null;

  return (
    <div
      className={`glass-subtle flex flex-wrap items-start gap-2.5 rounded-xl border border-[#A3339B]/30 px-3.5 py-2.5 text-[11px] leading-relaxed text-[#C7BBD2] ${className}`}
    >
      <span
        className={`mt-0.5 inline-flex shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
          isV3General
            ? 'border-[#DFFF4F]/35 bg-[#DFFF4F]/12 text-[#DFFF4F]'
            : 'border-[#A3339B]/40 bg-[#51245F]/45 text-[#E0B3FF]'
        }`}
      >
        {model.name} {model.version.startsWith('v') ? model.version : `v${model.version}`}
      </span>
      <p className="min-w-0 flex-1">
        {isV3General
          ? 'Scored by the general-purpose V3 cross-industry model (trained across 32 industries; unseen-brand Macro-F1 0.7305, unseen-industry Macro-F1 0.7495 on dual-model LLM-assisted evaluations). Validate critical business decisions against an independent human-reviewed Gold Set.'
          : isPaymentIndustry
            ? 'Active sentiment predictions use the V1 model trained on LLM-assisted payment-domain annotations. Validate critical decisions against an independent human-reviewed Gold Set.'
            : 'Active sentiment predictions use the V1 model (trained on payment-gateway data). For brands outside payment infrastructure, treat scores as directional only — not validated general-purpose accuracy.'}
      </p>
    </div>
  );
}
