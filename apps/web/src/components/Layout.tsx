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
  MessageSquare,
  Play,
  Sliders,
  TrendingUp,
} from 'lucide-react';
import { useAuth } from '../lib/auth-context';

export function Layout() {
  const { orgId } = useParams<{ orgId: string }>();
  const { session, logout } = useAuth();
  const navigate = useNavigate();

  const currentOrg = session?.organizations.find((o) => o.id === orgId) ?? session?.organizations[0];
  const base = `/app/${currentOrg?.id ?? ''}`;

  const navItems = [
    { to: `${base}/dashboard`, label: 'Overview', icon: BarChart3 },
    { to: `${base}/analytics/trends`, label: 'Historical Trends', icon: TrendingUp },
    { to: `${base}/brand`, label: 'Brand & Competitors', icon: Building2 },
    { to: `${base}/prompts`, label: 'Prompts', icon: MessageSquare },
    { to: `${base}/runs`, label: 'Benchmark Runs', icon: Play },
    { to: `${base}/analytics/sources`, label: 'Web Sources', icon: Globe },
    { to: `${base}/opportunities`, label: 'Opportunities', icon: Lightbulb },
    { to: `${base}/content`, label: 'Content Studio', icon: FileText },
    { to: `${base}/audits`, label: 'Website Audit', icon: Activity },
    { to: `${base}/settings/providers`, label: 'Providers & Quota', icon: Sliders },
    { to: `${base}/settings/ml`, label: 'ML & Annotations', icon: Cpu },
  ];

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="flex w-64 flex-col border-r border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-4">
          <Link to={`${base}/dashboard`} className="text-lg font-bold tracking-tight text-indigo-700">
            GEOlytics
          </Link>
          <p className="mt-0.5 text-xs text-slate-500">AI Search Visibility Intelligence</p>
        </div>

        <div className="border-b border-slate-200 px-4 py-3">
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Workspace
          </label>
          <select
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm"
            value={currentOrg?.id ?? ''}
            onChange={(e) => navigate(`/app/${e.target.value}/dashboard`)}
          >
            {session?.organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name} ({org.role})
              </option>
            ))}
          </select>
        </div>

        <nav className="flex-1 space-y-0.5 px-3 py-3">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-700 hover:bg-slate-100'
                }`
              }
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-slate-200 p-3 space-y-2">
          <Link
            to="/methodology"
            className="flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Methodology & Limitations</span>
          </Link>
          <div className="flex items-center justify-between px-3 pt-1">
            <div className="truncate text-xs text-slate-600">{session?.user.email}</div>
            <button
              type="button"
              onClick={handleLogout}
              title="Sign out"
              className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto p-6">
        <Outlet />
      </main>
    </div>
  );
}
