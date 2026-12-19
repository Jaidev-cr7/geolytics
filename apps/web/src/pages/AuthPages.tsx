import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Layers, Radar, ShieldCheck } from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';
import { useAuth, type AuthSession } from '../lib/auth-context';

function AuthSplitShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-screen grid-cols-1 bg-[#09090C] text-[#F5F5F7] lg:grid-cols-2">
      {/* Left Brand & Value Proposition Panel (Full 50% Half) */}
      <div className="hidden flex-col justify-between border-r border-[#262633] bg-[#09090C] p-12 lg:flex xl:p-16">
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-md bg-[#7C3AED] text-sm font-bold text-white"
              aria-hidden="true"
            >
              G
            </span>
            <span className="text-lg font-semibold tracking-tight text-[#F5F5F7]">GEOlytics</span>
          </div>

          <h1 className="mt-10 text-3xl font-semibold leading-tight tracking-[-0.02em] text-[#F5F5F7] xl:text-4xl">
            Measure how AI systems represent your brand.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-[#A1A1B0]">
            Run controlled LLM benchmarks and independent web research, track entity-specific sentiment across competitors, and inspect every source without fabricated citations.
          </p>

          <dl className="mt-10 space-y-6 border-t border-[#262633] pt-8">
            <div className="flex items-start gap-3.5">
              <Radar className="mt-0.5 h-4 w-4 shrink-0 text-[#8B5CF6]" strokeWidth={1.75} />
              <div>
                <dt className="text-sm font-semibold text-[#F5F5F7]">Real-Time Live Checks</dt>
                <dd className="mt-1 text-xs leading-relaxed text-[#A1A1B0]">
                  Ask buyer questions in natural language and inspect LLM answers, brand mentions, and web evidence side by side.
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-3.5">
              <Layers className="mt-0.5 h-4 w-4 shrink-0 text-[#8B5CF6]" strokeWidth={1.75} />
              <div>
                <dt className="text-sm font-semibold text-[#F5F5F7]">Entity-Aware Sentiment &amp; Aspects</dt>
                <dd className="mt-1 text-xs leading-relaxed text-[#A1A1B0]">
                  Four-class sentiment (Positive, Negative, Neutral, Mixed) attributed to each brand and aspect in comparative answers.
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-3.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#8B5CF6]" strokeWidth={1.75} />
              <div>
                <dt className="text-sm font-semibold text-[#F5F5F7]">Strict Evidence Separation</dt>
                <dd className="mt-1 text-xs leading-relaxed text-[#A1A1B0]">
                  Controlled LLM benchmarks, model-stated URLs, and independent Tavily web results are never blended into misleading scores.
                </dd>
              </div>
            </div>
          </dl>
        </div>

        <div className="mx-auto flex w-full max-w-lg items-center justify-between border-t border-[#262633] pt-5 text-xs text-[#717182]">
          <span>Multi-tenant GEO Intelligence</span>
          <Link to="/methodology" className="text-[#A1A1B0] underline-offset-4 hover:text-[#F5F5F7] hover:underline">
            Measurement Methodology
          </Link>
        </div>
      </div>

      {/* Right Full-Height Auth Panel (Full 50% Half — fills entire right side cleanly) */}
      <div className="flex min-h-screen flex-col justify-between bg-[#121216] px-6 py-10 sm:px-12 lg:p-12 xl:p-16">
        <div className="flex items-center justify-between lg:hidden">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-7 w-7 items-center justify-center rounded-md bg-[#7C3AED] text-xs font-bold text-white"
              aria-hidden="true"
            >
              G
            </span>
            <span className="text-base font-semibold tracking-tight text-[#F5F5F7]">GEOlytics</span>
          </div>
          <Link to="/methodology" className="text-xs text-[#A1A1B0] hover:text-[#F5F5F7]">
            Methodology
          </Link>
        </div>

        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center py-8">
          <h2 className="text-2xl font-semibold tracking-[-0.015em] text-[#F5F5F7] sm:text-3xl">{title}</h2>
          <p className="mt-2 text-sm text-[#A1A1B0]">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </div>

        <div className="mx-auto flex w-full max-w-lg items-center justify-between border-t border-[#262633] pt-5 text-xs text-[#717182]">
          <span>Session-bound CSRF &amp; HttpOnly auth</span>
          <span>Encrypted multi-tenant isolation</span>
        </div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<AuthSession>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setSession(data);
      const targetOrg = data.activeOrgId ?? data.organizations[0]?.id;
      navigate(targetOrg ? `/app/${targetOrg}/dashboard` : '/login');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please verify your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitShell
      title="Sign in to your workspace"
      subtitle="Enter your account credentials to continue to GEOlytics."
    >
      {error && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2.5 text-xs text-[#FB7185]"
        >
          {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-5">
        <div>
          <label htmlFor="login-email" className="block text-xs font-medium text-[#D4D4DE]">
            Work email
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            className="mt-2 w-full rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-[#F5F5F7] transition-colors"
          />
        </div>
        <div>
          <label htmlFor="login-password" className="block text-xs font-medium text-[#D4D4DE]">
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••••"
            className="mt-2 w-full rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-[#F5F5F7] transition-colors"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#7C3AED] px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-50"
        >
          <span>{submitting ? 'Signing in…' : 'Sign in'}</span>
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </form>

      <p className="mt-6 text-center text-xs text-[#A1A1B0]">
        New to GEOlytics?{' '}
        <Link to="/register" className="font-medium text-[#A855F7] hover:text-[#C4B5FD] hover:underline">
          Create a workspace
        </Link>
      </p>
    </AuthSplitShell>
  );
}

export function RegisterPage() {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 10) {
      setError('Password must be at least 10 characters long.');
      return;
    }
    setSubmitting(true);
    try {
      const data = await apiFetch<AuthSession>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, email, password, organizationName }),
      });
      setSession(data);
      const targetOrg = data.activeOrgId ?? data.organizations[0]?.id;
      navigate(targetOrg ? `/app/${targetOrg}/dashboard` : '/login');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed. Please check your details.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitShell
      title="Create your GEOlytics workspace"
      subtitle="Set up your isolated organization to start tracking AI brand visibility."
    >
      {error && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2.5 text-xs text-[#FB7185]"
        >
          {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-5">
        <div>
          <label htmlFor="register-name" className="block text-xs font-medium text-[#D4D4DE]">
            Full name
          </label>
          <input
            id="register-name"
            name="name"
            type="text"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Alex Rivera"
            className="mt-2 w-full rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-[#F5F5F7]"
          />
        </div>
        <div>
          <label htmlFor="register-org" className="block text-xs font-medium text-[#D4D4DE]">
            Workspace name
          </label>
          <input
            id="register-org"
            name="organization"
            type="text"
            autoComplete="organization"
            required
            value={organizationName}
            onChange={(e) => setOrganizationName(e.target.value)}
            placeholder="Acme Growth Analytics"
            className="mt-2 w-full rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-[#F5F5F7]"
          />
        </div>
        <div>
          <label htmlFor="register-email" className="block text-xs font-medium text-[#D4D4DE]">
            Work email
          </label>
          <input
            id="register-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="alex@acme.com"
            className="mt-2 w-full rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-[#F5F5F7]"
          />
        </div>
        <div>
          <label htmlFor="register-password" className="block text-xs font-medium text-[#D4D4DE]">
            Password
          </label>
          <input
            id="register-password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 10 characters"
            className="mt-2 w-full rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-[#F5F5F7]"
          />
          <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#717182]">
            <CheckCircle2 className={`h-3 w-3 ${password.length >= 10 ? 'text-emerald-400' : 'text-[#525266]'}`} />
            Minimum 10 characters
          </p>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#7C3AED] px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-50"
        >
          <span>{submitting ? 'Creating workspace…' : 'Create workspace'}</span>
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </form>

      <p className="mt-6 text-center text-xs text-[#A1A1B0]">
        Already have an account?{' '}
        <Link to="/login" className="font-medium text-[#A855F7] hover:text-[#C4B5FD] hover:underline">
          Sign in
        </Link>
      </p>
    </AuthSplitShell>
  );
}
