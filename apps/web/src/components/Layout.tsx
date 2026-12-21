import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  BookOpen,
  Building2,
  Cpu,
  FileText,
  Globe,
  Lightbulb,
  LogOut,
  Menu,
  MessageSquare,
  Play,
  Radar,
  Scale,
  SlidersHorizontal,
  TrendingUp,
  UserCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/auth-context';
import { AtmosphericBackground } from './ui/Glass';

export function Layout() {
  const { orgId } = useParams<{ orgId: string }>();
  const { session, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const currentOrg = session?.organizations.find((o) => o.id === orgId) ?? session?.organizations[0];
  const base = `/app/${currentOrg?.id ?? ''}`;
  const isPlatformAdmin = Boolean(session?.user.isPlatformAdmin);
  const isOrgAdmin = currentOrg?.role === 'ADMIN' || isPlatformAdmin;

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const navGroups = [
    {
      heading: 'Workspace',
      items: [
        { to: `${base}/dashboard`, label: 'Overview', icon: BarChart3 },
        { to: `${base}/brand`, label: 'Brands & Profiles', icon: Building2 },
      ],
    },
    {
      heading: 'Monitoring',
      items: [
        { to: `${base}/live-check`, label: 'Live Check', icon: Radar },
        { to: `${base}/prompts`, label: 'Prompts', icon: MessageSquare },
        { to: `${base}/runs`, label: 'Benchmark Runs', icon: Play },
      ],
    },
    {
      heading: 'Intelligence',
      items: [
        { to: `${base}/analytics/competitors`, label: 'Competitors & Sentiment', icon: Scale },
        { to: `${base}/analytics/trends`, label: 'Visibility Trends', icon: TrendingUp },
        { to: `${base}/analytics/sources`, label: 'Sources & Domains', icon: Globe },
      ],
    },
    {
      heading: 'Optimization',
      items: [
        { to: `${base}/opportunities`, label: 'Opportunities', icon: Lightbulb },
        { to: `${base}/content`, label: 'Content Studio', icon: FileText },
        { to: `${base}/audits`, label: 'Website Audits', icon: Activity },
      ],
    },
    {
      heading: 'Settings',
      items: [
        { to: `${base}/account`, label: 'Profile & Workspace', icon: UserCircle2 },
        ...(isOrgAdmin
          ? [{ to: `${base}/settings/providers`, label: 'Providers & BYOK', icon: SlidersHorizontal }]
          : []),
        ...(isPlatformAdmin
          ? [{ to: `${base}/settings/ml`, label: 'ML & Gold Sets', icon: Cpu }]
          : []),
      ],
    },
  ];

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const initials = (session?.user.name ?? 'G')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  const renderSidebar = (showClose: boolean) => (
    <div className="glass-sidebar flex h-full flex-col">
      {/* Brand mark */}
      <div className="flex items-center justify-between border-b border-[rgba(230,210,245,0.11)] px-4 py-4">
        <Link to={`${base}/dashboard`} className="group flex items-center gap-3">
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#DFFF4F]/35 bg-gradient-to-br from-[#51245F] via-[#24142C] to-[#100D16] shadow-[0_6px_18px_-6px_rgba(163,51,155,0.55)]">
            <span className="font-display text-sm font-extrabold tracking-tight text-[#F5F1F7]">G</span>
            <span
              className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[#DFFF4F] shadow-[0_0_8px_#DFFF4F]"
              aria-hidden="true"
            />
          </div>
          <div className="min-w-0">
            <div className="font-display text-[15px] font-bold tracking-[-0.02em] text-[#F5F1F7]">
              GEOlytics
            </div>
            <div className="text-[10px] font-medium tracking-wide text-[#81778B]">
              AI Visibility Intelligence
            </div>
          </div>
        </Link>
        {showClose && (
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-lg p-1.5 text-[#81778B] transition-colors hover:bg-[#31203A]/60 hover:text-[#F5F1F7] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Workspace switcher */}
      <div className="border-b border-[rgba(230,210,245,0.1)] px-3.5 py-3.5">
        <label
          htmlFor="workspace-select"
          className="block px-0.5 text-[10px] font-semibold uppercase tracking-[0.11em] text-[#81778B]"
        >
          Active Workspace
        </label>
        <select
          id="workspace-select"
          name="workspace"
          className="glass-input mt-1.5 w-full rounded-xl px-3 py-2 text-xs font-medium text-[#F5F1F7]"
          value={currentOrg?.id ?? ''}
          onChange={(e) => {
            setMobileNavOpen(false);
            navigate(`/app/${e.target.value}/dashboard`);
          }}
        >
          {session?.organizations.map((org) => (
            <option key={org.id} value={org.id}>
              {org.name} ({org.role})
            </option>
          ))}
        </select>
      </div>

      {/* Navigation groups */}
      <nav
        className="overscroll-contain flex-1 space-y-5 overflow-y-auto px-3 py-4"
        aria-label="Workspace navigation"
      >
        {navGroups.map((group) => (
          <div key={group.heading}>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#81778B]">
              {group.heading}
            </div>
            <div className="space-y-0.5">
              {group.items.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setMobileNavOpen(false)}
                  className={({ isActive }) =>
                    `group relative flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-[13px] font-medium transition-all duration-150 ${
                      isActive
                        ? 'border-[#DFFF4F]/25 bg-gradient-to-r from-[#DFFF4F]/15 via-[#51245F]/30 to-transparent text-[#F5F1F7] shadow-[inset_0_1px_0_rgba(255,248,255,0.08)]'
                        : 'border-transparent text-[#B0A7B8] hover:bg-[#31203A]/45 hover:text-[#F5F1F7]'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <span
                          className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-[#DFFF4F] shadow-[0_0_10px_rgba(223,255,79,0.75)]"
                          aria-hidden="true"
                        />
                      )}
                      <Icon
                        className={`h-4 w-4 shrink-0 transition-colors ${
                          isActive ? 'text-[#DFFF4F]' : 'text-[#81778B] group-hover:text-[#D7CBE3]'
                        }`}
                        strokeWidth={1.8}
                      />
                      <span className="min-w-0 truncate">{label}</span>
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer: Methodology + Account pill */}
      <div className="space-y-2 border-t border-[rgba(230,210,245,0.11)] p-3">
        <Link
          to="/methodology"
          onClick={() => setMobileNavOpen(false)}
          className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[#B0A7B8] transition-colors hover:bg-[#31203A]/45 hover:text-[#F5F1F7]"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-[#A3339B]" strokeWidth={1.8} />
          <span>Measurement Methodology</span>
        </Link>

        <div className="glass-subtle flex items-center justify-between gap-2 rounded-xl px-2.5 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#E6D2F5]/16 bg-gradient-to-br from-[#783A91]/60 to-[#24142C] font-display text-[11px] font-bold text-[#F5F1F7]">
              {initials || 'G'}
            </span>
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-[#F5F1F7]">{session?.user.name}</div>
              <div className="truncate text-[10px] text-[#81778B]" title={session?.user.email}>
                {session?.user.email}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            aria-label="Sign out"
            className="shrink-0 rounded-lg p-1.5 text-[#81778B] transition-colors hover:bg-[#31203A]/70 hover:text-[#DFFF4F]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="relative flex min-h-screen bg-[#09080E] text-[#F5F1F7]">
      <AtmosphericBackground />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-[#DFFF4F] focus:px-3.5 py-2 focus:text-xs focus:font-semibold focus:text-[#09080E]"
      >
        Skip to content
      </a>

      {/* Desktop glass sidebar */}
      <aside className="relative z-20 hidden w-[252px] shrink-0 lg:block">
        <div className="sticky top-0 h-screen">{renderSidebar(false)}</div>
      </aside>

      {/* Mobile glass drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-[#05030A]/75 backdrop-blur-sm"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-72 max-w-[85vw]">{renderSidebar(true)}</aside>
        </div>
      )}

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        {/* Mobile frosted top bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[rgba(230,210,245,0.12)] bg-[#140E1D]/85 px-4 py-3 backdrop-blur-xl lg:hidden">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="rounded-xl border border-[rgba(230,210,245,0.14)] bg-[#24142C]/60 p-2 text-[#F5F1F7] hover:bg-[#31203A]"
            aria-label="Open navigation"
          >
            <Menu className="h-4 w-4" />
          </button>
          <Link to={`${base}/dashboard`} className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-[#DFFF4F]" aria-hidden="true" />
            <span className="font-display text-sm font-bold tracking-tight text-[#F5F1F7]">GEOlytics</span>
          </Link>
          <Link
            to={`${base}/live-check`}
            className="btn-lime inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs"
          >
            <Radar className="h-3.5 w-3.5" />
            <span>Live Check</span>
          </Link>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1380px] flex-1 px-4 py-6 outline-none sm:px-6 lg:px-9 lg:py-8"
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
