import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Eye, EyeOff, KeyRound, Layers, Mail, Radar, ShieldCheck } from 'lucide-react';
import { AtmosphericBackground } from '../components/ui/Glass';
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
    <div className="relative grid min-h-screen grid-cols-1 bg-[#09080E] text-[#F5F1F7] lg:grid-cols-12">
      <AtmosphericBackground />

      {/* Left Brand Showcase (6 cols) */}
      <div className="relative z-10 hidden flex-col justify-between border-r border-[rgba(230,210,245,0.1)] p-12 lg:col-span-6 lg:flex xl:p-16">
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center">
          <div className="flex items-center gap-3">
            <div className="relative flex h-10 w-10 items-center justify-center rounded-2xl border border-[#DFFF4F]/35 bg-gradient-to-br from-[#51245F] via-[#24142C] to-[#100D16] shadow-[0_8px_24px_-6px_rgba(163,51,155,0.65)]">
              <span className="font-display text-base font-extrabold text-[#F5F1F7]">G</span>
              <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[#DFFF4F] shadow-[0_0_10px_#DFFF4F]" />
            </div>
            <div>
              <div className="font-display text-xl font-bold tracking-[-0.025em] text-[#F5F1F7]">
                GEOlytics
              </div>
              <div className="text-[11px] font-medium tracking-wide text-[#B0A7B8]">
                AI Search Visibility Intelligence
              </div>
            </div>
          </div>

          <h1 className="mt-10 font-display text-3xl font-bold leading-[1.15] tracking-[-0.03em] text-[#F5F1F7] xl:text-[40px]">
            See exactly how AI systems represent your brand.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-[#B0A7B8]">
            Run repeated, controlled LLM benchmarks and independent web-search audits, measure aspect-level sentiment across competitors, and trace every insight back to verifiable evidence.
          </p>

          {/* Workflow Glass Strip */}
          <div className="glass-elevated mt-8 rounded-2xl p-4">
            <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#DFFF4F]">
              Evidence-First Intelligence Loop
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs font-medium text-[#F5F1F7]">
              {['Monitor', 'Compare', 'Diagnose', 'Explain', 'Improve', 'Measure again'].map((step, i) => (
                <span key={step} className="inline-flex items-center gap-2">
                  <span className="rounded-lg border border-[rgba(230,210,245,0.16)] bg-[#1B1422]/80 px-2.5 py-1 text-[11px]">
                    {step}
                  </span>
                  {i < 5 && <span className="text-[#81778B]">→</span>}
                </span>
              ))}
            </div>
          </div>

          <dl className="mt-8 space-y-5 border-t border-[rgba(230,210,245,0.11)] pt-7">
            <div className="flex items-start gap-3.5">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#DFFF4F]/25 bg-[#DFFF4F]/10 text-[#DFFF4F]">
                <Radar className="h-4 w-4" strokeWidth={1.8} />
              </div>
              <div>
                <dt className="text-sm font-semibold text-[#F5F1F7]">Real-Time Live Checks &amp; Repeated Runs</dt>
                <dd className="mt-0.5 text-xs leading-relaxed text-[#B0A7B8]">
                  Inspect live model answers alongside 95% bootstrap confidence intervals and paired period comparisons.
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-3.5">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#A3339B]/35 bg-[#51245F]/35 text-[#E0B3FF]">
                <Layers className="h-4 w-4" strokeWidth={1.8} />
              </div>
              <div>
                <dt className="text-sm font-semibold text-[#F5F1F7]">Entity-Aware Four-Class Sentiment</dt>
                <dd className="mt-0.5 text-xs leading-relaxed text-[#B0A7B8]">
                  Positive, Negative, Neutral, and Mixed sentiment attributed per brand and aspect with Gold Set governance.
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-3.5">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#5CE1E6]/30 bg-[#5CE1E6]/10 text-[#8EF0F5]">
                <ShieldCheck className="h-4 w-4" strokeWidth={1.8} />
              </div>
              <div>
                <dt className="text-sm font-semibold text-[#F5F1F7]">Strict Provenance &amp; Evidence Separation</dt>
                <dd className="mt-0.5 text-xs leading-relaxed text-[#B0A7B8]">
                  LLM benchmarks, provider citations, model-stated URLs, and independent web search results are never pooled.
                </dd>
              </div>
            </div>
          </dl>
        </div>

        <div className="mx-auto flex w-full max-w-lg items-center justify-between border-t border-[rgba(230,210,245,0.1)] pt-5 text-xs text-[#81778B]">
          <span>Multi-tenant GEO Intelligence</span>
          <Link to="/methodology" className="text-[#B0A7B8] underline-offset-4 hover:text-[#DFFF4F] hover:underline">
            Measurement Methodology
          </Link>
        </div>
      </div>

      {/* Right Glass Auth Column (6 cols) */}
      <div className="relative z-10 flex min-h-screen flex-col justify-between px-5 py-8 sm:px-10 lg:col-span-6 lg:p-12 xl:p-16">
        <div className="flex items-center justify-between lg:hidden">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#DFFF4F]/35 bg-[#24142C] font-display text-xs font-extrabold text-[#F5F1F7]">
              G
            </span>
            <span className="font-display text-base font-bold tracking-tight text-[#F5F1F7]">GEOlytics</span>
          </div>
          <Link to="/methodology" className="text-xs text-[#B0A7B8] hover:text-[#DFFF4F]">
            Methodology
          </Link>
        </div>

        <div className="mx-auto flex w-full max-w-[460px] flex-1 flex-col justify-center py-8">
          <div className="glass-elevated rounded-3xl p-7 sm:p-9">
            <h2 className="font-display text-2xl font-bold tracking-[-0.02em] text-[#F5F1F7] sm:text-[26px]">
              {title}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#B0A7B8] sm:text-sm">{subtitle}</p>
            <div className="mt-7">{children}</div>
          </div>
        </div>

        <div className="mx-auto flex w-full max-w-[460px] items-center justify-between text-[11px] text-[#81778B]">
          <span>HttpOnly session + CSRF protected</span>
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
  const [showPassword, setShowPassword] = useState(false);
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
      title="Welcome back"
      subtitle="Sign in with your workspace credentials to access your AI visibility intelligence."
    >
      {error && (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2.5 text-xs text-[#FF8FA0]"
        >
          {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-5">
        <div>
          <label htmlFor="login-email" className="block text-xs font-medium text-[#E5DCEB]">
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
            className="glass-input mt-2 w-full rounded-xl px-3.5 py-2.5 text-[#F5F1F7]"
          />
        </div>
        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="login-password" className="block text-xs font-medium text-[#E5DCEB]">
              Password
            </label>
            <Link
              to="/forgot-password"
              className="text-xs font-medium text-[#DFFF4F] transition-colors hover:text-[#EBFF7A] hover:underline"
            >
              Forgot password?
            </Link>
          </div>
          <div className="relative mt-2">
            <input
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="glass-input w-full rounded-xl py-2.5 pl-3.5 pr-10 text-[#F5F1F7]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[#81778B] hover:text-[#F5F1F7]"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="btn-lime mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:opacity-50"
        >
          <span>{submitting ? 'Signing in…' : 'Sign in to workspace'}</span>
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </form>

      <p className="mt-6 text-center text-xs text-[#B0A7B8]">
        New to GEOlytics?{' '}
        <Link to="/register" className="font-semibold text-[#DFFF4F] hover:underline">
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
  const [showPassword, setShowPassword] = useState(false);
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
      title="Create your workspace"
      subtitle="Launch an isolated multi-tenant workspace to start benchmarking brand visibility."
    >
      {error && (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2.5 text-xs text-[#FF8FA0]"
        >
          {error}
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label htmlFor="register-name" className="block text-xs font-medium text-[#E5DCEB]">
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
            className="glass-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-[#F5F1F7]"
          />
        </div>
        <div>
          <label htmlFor="register-org" className="block text-xs font-medium text-[#E5DCEB]">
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
            placeholder="Acme Growth Intelligence"
            className="glass-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-[#F5F1F7]"
          />
        </div>
        <div>
          <label htmlFor="register-email" className="block text-xs font-medium text-[#E5DCEB]">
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
            className="glass-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-[#F5F1F7]"
          />
        </div>
        <div>
          <label htmlFor="register-password" className="block text-xs font-medium text-[#E5DCEB]">
            Password
          </label>
          <div className="relative mt-1.5">
            <input
              id="register-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
              className="glass-input w-full rounded-xl py-2.5 pl-3.5 pr-10 text-[#F5F1F7]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[#81778B] hover:text-[#F5F1F7]"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#81778B]">
            <CheckCircle2
              className={`h-3.5 w-3.5 ${password.length >= 10 ? 'text-[#DFFF4F]' : 'text-[#5A4D66]'}`}
            />
            Minimum 10 characters
          </p>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="btn-lime mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:opacity-50"
        >
          <span>{submitting ? 'Creating workspace…' : 'Create workspace'}</span>
          {!submitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </form>

      <p className="mt-6 text-center text-xs text-[#B0A7B8]">
        Already have an account?{' '}
        <Link to="/login" className="font-semibold text-[#DFFF4F] hover:underline">
          Sign in
        </Link>
      </p>
    </AuthSplitShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setSubmittedMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process password reset request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitShell
      title="Reset your password"
      subtitle="Enter your workspace email to issue a single-use, 15-minute password reset link."
    >
      {error && (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2.5 text-xs text-[#FF8FA0]"
        >
          {error}
        </div>
      )}

      {submittedMessage ? (
        <div className="space-y-5">
          <div
            role="status"
            className="rounded-2xl border border-[#C8F560]/30 bg-[#C8F560]/10 p-4 text-xs leading-relaxed text-[#D9FA84]"
          >
            <div className="flex items-center gap-2 font-semibold">
              <Mail className="h-4 w-4 shrink-0" />
              <span>Reset request received</span>
            </div>
            <p className="mt-2 text-[#E5DCEB]">{submittedMessage}</p>
            <p className="mt-2 text-[11px] text-[#B0A7B8]">
              Running locally without SMTP? Retrieve your single-use reset link from the backend API logs (
              <code className="text-[#DFFF4F]">docker compose logs api</code>) or continue directly to the reset form if you have your token.
            </p>
          </div>

          <Link
            to="/reset-password"
            className="btn-lime inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm"
          >
            <KeyRound className="h-4 w-4" />
            <span>Enter Reset Token</span>
          </Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-5">
          <div>
            <label htmlFor="forgot-email" className="block text-xs font-medium text-[#E5DCEB]">
              Work email
            </label>
            <input
              id="forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="glass-input mt-2 w-full rounded-xl px-3.5 py-2.5 text-[#F5F1F7]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-lime inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:opacity-50"
          >
            <span>{submitting ? 'Issuing reset link…' : 'Send reset instructions'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" />}
          </button>
        </form>
      )}

      <p className="mt-6 text-center text-xs text-[#B0A7B8]">
        <Link to="/login" className="inline-flex items-center gap-1.5 font-semibold text-[#DFFF4F] hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to sign in</span>
        </Link>
      </p>
    </AuthSplitShell>
  );
}

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const [token, setToken] = useState(searchParams.get('token') ?? '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 10) {
      setError('Password must be at least 10 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ message: string }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim(), password }),
      });
      setSuccessMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reset password. The token may be invalid or expired.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthSplitShell
      title="Set a new password"
      subtitle="Enter your single-use reset token and choose a strong new password (all existing sessions will be signed out)."
    >
      {error && (
        <div
          role="alert"
          className="mb-5 rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2.5 text-xs text-[#FF8FA0]"
        >
          {error}
        </div>
      )}

      {successMessage ? (
        <div className="space-y-5">
          <div
            role="status"
            className="rounded-2xl border border-[#C8F560]/30 bg-[#C8F560]/10 p-4 text-xs leading-relaxed text-[#D9FA84]"
          >
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Password updated</span>
            </div>
            <p className="mt-2 text-[#E5DCEB]">{successMessage}</p>
          </div>
          <Link
            to="/login"
            className="btn-lime inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm"
          >
            <span>Continue to sign in</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label htmlFor="reset-token" className="block text-xs font-medium text-[#E5DCEB]">
              Reset token
            </label>
            <input
              id="reset-token"
              name="token"
              type="text"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste your single-use reset token"
              className="glass-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 font-mono text-xs text-[#F5F1F7]"
            />
          </div>
          <div>
            <label htmlFor="reset-password" className="block text-xs font-medium text-[#E5DCEB]">
              New password
            </label>
            <div className="relative mt-1.5">
              <input
                id="reset-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={10}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 10 characters"
                className="glass-input w-full rounded-xl py-2.5 pl-3.5 pr-10 text-[#F5F1F7]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-[#81778B] hover:text-[#F5F1F7]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#81778B]">
              <CheckCircle2
                className={`h-3.5 w-3.5 ${password.length >= 10 ? 'text-[#DFFF4F]' : 'text-[#5A4D66]'}`}
              />
              Minimum 10 characters
            </p>
          </div>
          <div>
            <label htmlFor="reset-password-confirm" className="block text-xs font-medium text-[#E5DCEB]">
              Confirm new password
            </label>
            <input
              id="reset-password-confirm"
              name="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              minLength={10}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your new password"
              className="glass-input mt-1.5 w-full rounded-xl px-3.5 py-2.5 text-[#F5F1F7]"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="btn-lime mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm disabled:opacity-50"
          >
            <span>{submitting ? 'Updating password…' : 'Update password'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" />}
          </button>
        </form>
      )}

      <p className="mt-6 text-center text-xs text-[#B0A7B8]">
        <Link to="/login" className="inline-flex items-center gap-1.5 font-semibold text-[#DFFF4F] hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to sign in</span>
        </Link>
      </p>
    </AuthSplitShell>
  );
}
