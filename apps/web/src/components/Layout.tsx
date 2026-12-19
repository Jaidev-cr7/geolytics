import { useState } from 'react';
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
  Sliders,
  TrendingUp,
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

  const navGroups = [
    {
      heading: 'Analytics',
      items: [
        { to: `${base}/dashboard`, label: 'Overview', icon: BarChart3 },
        { to: `${base}/analytics/trends`, label: 'Historical Trends', icon: TrendingUp },
        { to: `${base}/analytics/sources`, label: 'Web Sources', icon: Globe },
      ],
    },
    {
      heading: 'Collection',
      items: [
        { to: `${base}/brand`, label: 'Brands & Competitors', icon: Building2 },
        { to: `${base}/prompts`, label: 'Prompts', icon: MessageSquare },
        { to: `${base}/runs`, label: 'Benchmark Runs', icon: Play },
      ],
    },
    {
      heading: 'Optimization',
      items: [
        { to: `${base}/opportunities`, label: 'Opportunities', icon: Lightbulb },
        { to: `${base}/content`, label: 'Content Studio', icon: FileText },
        { to: `${base}/audits`, label: 'Website Audit', icon: Activity },
      ],
    },
    {
      heading: 'System',
      items: [
        { to: `${base}/settings/providers`, label: 'Providers & Quota', icon: Sliders },
        { to: `${base}/settings/ml`, label: 'ML & Annotations', icon: Cpu },
      ],
    },
  ];

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#111114]">
      <div className="flex items-center justify-between border-b border-[#232329] px-4 py-3.5">
        <Link to={`${base}/dashboard`} className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-sm bg-[#8B5CF6]" aria-hidden="true" />
          <span className="text-sm font-semibold tracking-tight text-[#F4F4F6]">GEOlytics</span>
        </Link>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="rounded p-1 text-[#71717A] hover:bg-[#18181C] hover:text-[#F4F4F6] lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="border-b border-[#232329] px-3.5 py-3">
        <label
          htmlFor="workspace-select"
          className="block text-[10px] font-medium uppercase tracking-wider text-[#71717A]"
        >
          Workspace
        </label>
        <select
          id="workspace-select"
          className="mt-1.5 w-full rounded-md border border-[#27272E] bg-[#141418] px-2.5 py-1.5 text-xs font-medium text-[#F4F4F6] transition-colors hover:border-[#3F3F46]"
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

      <nav className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3.5" aria-label="Main navigation">
        {navGroups.map((group) => (
          <div key={group.heading}>
            <div className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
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
                        ? 'bg-[#8B5CF6]/12 text-[#F4F4F6] border-l-2 border-[#8B5CF6] rounded-l-none'
                        : 'text-[#A1A1AA] hover:bg-[#18181C] hover:text-[#F4F4F6]'
                    }`
                  }
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{label}</span>
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-[#232329] p-3 space-y-2">
        <Link
          to="/methodology"
          onClick={() => setMobileNavOpen(false)}
          className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-[#A1A1AA] transition-colors hover:bg-[#18181C] hover:text-[#F4F4F6]"
        >
          <BookOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>Methodology & Limitations</span>
        </Link>
        <div className="flex items-center justify-between px-2.5 pt-1">
          <div className="truncate text-xs text-[#71717A]" title={session?.user.email}>
            {session?.user.email}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            aria-label="Sign out"
            className="rounded p-1 text-[#71717A] transition-colors hover:bg-[#18181C] hover:text-[#F4F4F6]"
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#09090B] text-[#F4F4F6]">
      {/* Desktop sidebar */}
      <aside className="hidden w-60 shrink-0 border-r border-[#232329] lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-64 border-r border-[#232329]">{sidebarContent}</aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile header bar */}
        <header className="flex items-center justify-between border-b border-[#232329] bg-[#111114] px-4 py-3 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="rounded-md p-1.5 text-[#A1A1AA] hover:bg-[#18181C] hover:text-[#F4F4F6]"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="text-sm font-semibold tracking-tight text-[#F4F4F6]">GEOlytics</span>
          <span className="w-8" />
        </header>

        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
