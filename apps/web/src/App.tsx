import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AtmosphericBackground } from './components/ui/Glass';
import { AuthProvider, useAuth } from './lib/auth-context';
import { AccountPage } from './pages/AccountPage';
import { AuditsPage } from './pages/AuditsPage';
import { LoginPage, RegisterPage, ForgotPasswordPage, ResetPasswordPage } from './pages/AuthPages';
import { BrandsPage } from './pages/BrandsPage';
import { CompetitorsPage } from './pages/CompetitorsPage';
import { ContentStudioPage } from './pages/ContentStudioPage';
import { DashboardPage } from './pages/DashboardPage';
import { LiveCheckPage } from './pages/LiveCheckPage';
import { OpportunitiesPage } from './pages/OpportunitiesPage';
import { PromptsPage } from './pages/PromptsPage';
import { ResponseDetailPage, RunDetailPage, RunsListPage } from './pages/RunsPage';
import { MethodologyPage, MlSettingsPage, ProvidersSettingsPage } from './pages/SettingsPages';
import { SourcesPage } from './pages/SourcesPage';
import { TrendsPage } from './pages/TrendsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 10000 },
  },
});

function SessionLoader({ label }: { label: string }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[#09080E] text-[#F5F1F7]">
      <AtmosphericBackground />
      <div className="glass-elevated relative z-10 flex items-center gap-3 rounded-2xl px-6 py-4">
        <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#DFFF4F]" />
        <span className="text-xs font-medium tracking-wide text-[#B0A7B8]">{label}</span>
      </div>
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) return <SessionLoader label="Restoring secure workspace session…" />;
  if (!session) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function HomeRedirect() {
  const { session, loading } = useAuth();
  if (loading) return <SessionLoader label="Loading GEOlytics…" />;
  const orgId = session?.activeOrgId ?? session?.organizations[0]?.id;
  return <Navigate to={orgId ? `/app/${orgId}/dashboard` : '/login'} replace />;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/methodology" element={<MethodologyPage />} />

            <Route
              path="/app/:orgId"
              element={
                <ProtectedRoute>
                  <Layout />
                </ProtectedRoute>
              }
            >
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="live-check" element={<LiveCheckPage />} />
              <Route path="analytics/trends" element={<TrendsPage />} />
              <Route path="analytics/sources" element={<SourcesPage />} />
              <Route path="analytics/competitors" element={<CompetitorsPage />} />
              <Route path="brand" element={<BrandsPage />} />
              <Route path="prompts" element={<PromptsPage />} />
              <Route path="runs" element={<RunsListPage />} />
              <Route path="runs/:batchId" element={<RunDetailPage />} />
              <Route path="responses/:responseId" element={<ResponseDetailPage />} />
              <Route path="opportunities" element={<OpportunitiesPage />} />
              <Route path="content" element={<ContentStudioPage />} />
              <Route path="audits" element={<AuditsPage />} />
              <Route path="account" element={<AccountPage />} />
              {/* Protected platform-admin routes (hidden from ordinary user navigation, enforced server-side) */}
              <Route path="settings/providers" element={<ProvidersSettingsPage />} />
              <Route path="settings/ml" element={<MlSettingsPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
