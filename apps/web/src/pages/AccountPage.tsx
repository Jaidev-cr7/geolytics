import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Building2, Plus, Shield, UserCircle2 } from 'lucide-react';
import { GlassPanel, PageHeader } from '../components/ui/Glass';
import { apiFetch, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth-context';

interface MemberRow {
  id: string;
  role: string;
  joinedAt: string;
  user: { id: string; name: string; email: string; lastLoginAt: string | null };
}

export function AccountPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { session, refresh } = useAuth();
  const navigate = useNavigate();
  const [newOrgName, setNewOrgName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const currentOrg = session?.organizations.find((o) => o.id === orgId) ?? session?.organizations[0];
  const isOrgAdmin = currentOrg?.role === 'ADMIN';

  const { data: membersData } = useQuery({
    queryKey: ['org-members', orgId],
    queryFn: () => apiFetch<{ members: MemberRow[] }>(`/orgs/${orgId}/members`),
    enabled: Boolean(orgId && isOrgAdmin),
  });

  const createOrg = useMutation({
    mutationFn: () =>
      apiFetch<{ organization: { id: string } }>('/orgs', {
        method: 'POST',
        body: JSON.stringify({ name: newOrgName.trim() }),
      }),
    onSuccess: async (res) => {
      setNewOrgName('');
      setError(null);
      await refresh();
      navigate(`/app/${res.organization.id}/dashboard`);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to create workspace'),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workspace & Access"
        title="Profile & Workspace"
        subtitle="Manage your account identity, isolated multi-tenant organizations, and role-based workspace membership."
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Profile Card */}
        <GlassPanel variant="elevated" className="p-5 sm:p-6">
          <div className="flex items-center gap-2.5 text-sm font-semibold text-[#F5F1F7]">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#DFFF4F]/30 bg-[#DFFF4F]/12 text-[#DFFF4F]">
              <UserCircle2 className="h-4 w-4" />
            </span>
            <h2 className="font-display text-base">Your Account</h2>
          </div>
          <dl className="mt-5 space-y-3.5 text-xs">
            <div className="flex items-center justify-between border-b border-[rgba(230,210,245,0.1)] pb-3">
              <dt className="text-[#81778B]">Name</dt>
              <dd className="font-semibold text-[#F5F1F7]">{session?.user.name}</dd>
            </div>
            <div className="flex items-center justify-between border-b border-[rgba(230,210,245,0.1)] pb-3">
              <dt className="text-[#81778B]">Email</dt>
              <dd className="font-mono text-[#E5DCEB]">{session?.user.email}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-[#81778B]">Current Workspace Role</dt>
              <dd className="rounded-full border border-[#DFFF4F]/35 bg-[#DFFF4F]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#DFFF4F]">
                {currentOrg?.role ?? 'MEMBER'}
              </dd>
            </div>
          </dl>
        </GlassPanel>

        {/* Workspaces Card */}
        <GlassPanel className="p-5 sm:p-6">
          <div className="flex items-center gap-2.5 text-sm font-semibold text-[#F5F1F7]">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#A3339B]/35 bg-[#51245F]/35 text-[#E0B3FF]">
              <Building2 className="h-4 w-4" />
            </span>
            <h2 className="font-display text-base">Your Workspaces</h2>
          </div>
          <div className="mt-4 space-y-2">
            {(session?.organizations ?? []).map((org) => (
              <div
                key={org.id}
                className={`glass-subtle flex items-center justify-between rounded-xl px-3.5 py-2.5 text-xs ${
                  org.id === currentOrg?.id ? 'border-[#DFFF4F]/35' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-[#F5F1F7]">{org.name}</div>
                  <div className="font-mono text-[10px] text-[#81778B]">{org.slug}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 px-2 py-0.5 text-[10px] text-[#B0A7B8]">
                    {org.role}
                  </span>
                  {org.id !== currentOrg?.id && (
                    <button
                      type="button"
                      onClick={() => navigate(`/app/${org.id}/dashboard`)}
                      className="text-[11px] font-semibold text-[#DFFF4F] hover:underline"
                    >
                      Switch
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newOrgName.trim().length >= 2) createOrg.mutate();
            }}
            className="mt-4 flex gap-2 border-t border-[rgba(230,210,245,0.1)] pt-4"
          >
            <input
              type="text"
              aria-label="New workspace name"
              required
              minLength={2}
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              placeholder="Create a new workspace…"
              className="glass-input min-w-0 flex-1 rounded-xl px-3 py-2 text-xs text-[#F5F1F7]"
            />
            <button
              type="submit"
              disabled={createOrg.isPending}
              className="btn-lime inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create</span>
            </button>
          </form>
          {error && (
            <p role="alert" className="mt-2 text-xs text-[#FF8FA0]">
              {error}
            </p>
          )}
        </GlassPanel>
      </div>

      {/* Workspace Members (Org ADMINs only) */}
      {isOrgAdmin && (
        <GlassPanel className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-[rgba(230,210,245,0.11)] px-5 py-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F5F1F7]">
              <Shield className="h-4 w-4 text-[#DFFF4F]" />
              <h2 className="font-display text-base">Workspace Members</h2>
            </div>
            <span className="font-mono text-xs tabular-nums text-[#81778B]">
              {membersData?.members.length ?? 0} members
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="glass-table-head text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="px-5 py-3 font-semibold">Name</th>
                  <th className="px-4 py-3 font-semibold">Email</th>
                  <th className="px-4 py-3 font-semibold">Role</th>
                  <th className="px-5 py-3 text-right font-semibold">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(230,210,245,0.08)]">
                {(membersData?.members ?? []).map((m) => (
                  <tr key={m.id} className="glass-row">
                    <td className="px-5 py-3 font-semibold text-[#F5F1F7]">{m.user.name}</td>
                    <td className="px-4 py-3 font-mono text-[#B0A7B8]">{m.user.email}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full border border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 px-2 py-0.5 text-[10px] font-medium text-[#E5DCEB]">
                        {m.role}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-[#81778B]">
                      {new Date(m.joinedAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassPanel>
      )}
    </div>
  );
}
