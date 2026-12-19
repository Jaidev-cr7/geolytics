import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  BookOpen,
  Building2,
  FileText,
  Globe,
  Lightbulb,
  LogOut,
  Menu,
  MessageSquare,
  Play,
  Radar,
  Scale,
  TrendingUp,
  UserCircle2,
  X,
} from 'lucide-react';
import { useAuth } from '../lib/auth-context';

export function Layout() {
  const { orgId } = useParams<{ orgId: string }>();
  const { session, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const currentOrg = session?.organizations.find((o) => o.id === orgId) ?? session?.organizations[0];
  const base = `/app/${currentOrg?.id ?? ''}`;

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  // Clear, user-focused navigation — SYSTEM group intentionally omitted from user sidebar
  const navGroups = [
    {
      heading: 'Workspace',
      items: [
        { to: `${base}/dashboard`, label: 'Overview', icon: BarChart3 },
        { to: `${base}/brand`, label: 'Brand', icon: Building2 },
      ],
    },
    {
      heading: 'Research',
      items: [
        { to: `${base}/live-check`, label: 'Live Check', icon: Radar },
        { to: `${base}/prompts`, label: 'Prompts', icon: MessageSquare },
        { to: `${base}/runs`, label: 'Runs', icon: Play },
      ],
    },
    {
      heading: 'Intelligence',
      items: [
        { to: `${base}/analytics/trends`, label: 'Trends', icon: TrendingUp },
        { to: `${base}/analytics/sources`, label: 'Sources', icon: Globe },
        { to: `${base}/analytics/competitors`, label: 'Competitors', icon: Scale },
      ],
    },
    {
      heading: 'Optimization',
      items: [
        { to: `${base}/opportunities`, label: 'Opportunities', icon: Lightbulb },
        { to: `${base}/content`, label: 'Content', icon: FileText },
        { to: `${base}/audits`, label: 'Website Audits', icon: Activity },
      ],
    },
    {
      heading: 'Account',
      items: [{ to: `${base}/account`, label: 'Profile & Workspace', icon: UserCircle2 }],
    },
  ];

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#121216]">
      <div className="flex items-center justify-between border-b border-[#262633] px-4 py-3.5">
        <Link to={`${base}/dashboard`} className="flex items-center gap-2.5">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#7C3AED] text-[11px] font-bold tracking-tight text-white"
            aria-hidden="true"
          >
            G
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold tracking-tight text-[#F5F5F7]">GEOlytics</div>
            <div className="text-[10px] text-[#717182]">AI Visibility Intelligence</div>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="rounded-md p-1.5 text-[#717182] hover:bg-[#20202A] hover:text-[#F5F5F7] lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="border-b border-[#262633] px-3.5 py-3">
        <label
          htmlFor="workspace-select"
          className="block text-[10px] font-medium uppercase tracking-wider text-[#717182]"
        >
          Workspace
        </label>
        <select
          id="workspace-select"
          name="workspace"
          className="mt-1.5 w-full rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs font-medium text-[#F5F5F7] transition-colors hover:border-[#4B4B63]"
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

      <nav
        className="overscroll-contain flex-1 space-y-5 overflow-y-auto px-2.5 py-4"
        aria-label="Workspace navigation"
      >
        {navGroups.map((group) => (
          <div key={group.heading}>
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-[#717182]">
              {group.heading}
            </div>
            <div className="space-y-0.5">
              {group.items.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setMobileNavOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
                      isActive
                        ? 'border-l-2 border-[#8B5CF6] rounded-l-none bg-[#18181F] text-[#F5F5F7]'
                        : 'text-[#A1A1B0] hover:bg-[#18181F] hover:text-[#F5F5F7]'
                    }`
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                  <span className="min-w-0 truncate">{label}</span>
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-[#262633] p-3 space-y-2">
        <Link
          to="/methodology"
          onClick={() => setMobileNavOpen(false)}
          className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-[#A1A1B0] transition-colors hover:bg-[#18181F] hover:text-[#F5F5F7]"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span>Methodology</span>
        </Link>
        <div className="flex items-center justify-between gap-2 rounded-md bg-[#18181F] px-2.5 py-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-[#F5F5F7]">{session?.user.name}</div>
            <div className="truncate text-[11px] text-[#717182]" title={session?.user.email}>
              {session?.user.email}
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            aria-label="Sign out"
            className="shrink-0 rounded p-1.5 text-[#717182] transition-colors hover:bg-[#20202A] hover:text-[#F5F5F7]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#09090C] text-[#F5F5F7]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-[#7C3AED] focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-white"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="hidden w-60 shrink-0 border-r border-[#262633] lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-black/75"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-64 border-r border-[#262633]">{sidebarContent}</aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile header bar */}
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[#262633] bg-[#121216] px-4 py-3 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="rounded-md p-1.5 text-[#A1A1B0] hover:bg-[#20202A] hover:text-[#F5F5F7]"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="text-sm font-semibold tracking-tight text-[#F5F5F7]">GEOlytics</span>
          <Link
            to={`${base}/live-check`}
            className="rounded-md bg-[#7C3AED] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#6D28D9]"
          >
            Live Check
          </Link>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-6 outline-none sm:px-6 lg:px-8"
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
