import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Building2, Plus, Shield, UserCircle2 } from 'lucide-react';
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
      <div className="border-b border-[#262633] pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Profile &amp; Workspace</h1>
        <p className="mt-1 text-xs text-[#A1A1B0]">
          Manage your account details, workspace membership, and isolated organizations.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Profile Card */}
        <section className="rounded-xl border border-[#262633] bg-[#121216] p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F5F5F7]">
            <UserCircle2 className="h-4 w-4 text-[#8B5CF6]" />
            <h2>Your Account</h2>
          </div>
          <dl className="mt-4 space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-[#262633] pb-2.5">
              <dt className="text-[#717182]">Name</dt>
              <dd className="font-medium text-[#F5F5F7]">{session?.user.name}</dd>
            </div>
            <div className="flex items-center justify-between border-b border-[#262633] pb-2.5">
              <dt className="text-[#717182]">Email</dt>
              <dd className="font-mono text-[#D4D4DE]">{session?.user.email}</dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-[#717182]">Current Workspace Role</dt>
              <dd className="rounded border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-2 py-0.5 text-[11px] font-medium text-[#C4B5FD]">
                {currentOrg?.role ?? 'MEMBER'}
              </dd>
            </div>
          </dl>
        </section>

        {/* Workspaces Card */}
        <section className="rounded-xl border border-[#262633] bg-[#121216] p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F5F5F7]">
            <Building2 className="h-4 w-4 text-[#8B5CF6]" />
            <h2>Your Workspaces</h2>
          </div>
          <div className="mt-4 space-y-2">
            {(session?.organizations ?? []).map((org) => (
              <div
                key={org.id}
                className="flex items-center justify-between rounded-lg border border-[#262633] bg-[#18181F] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-[#F5F5F7]">{org.name}</div>
                  <div className="font-mono text-[10px] text-[#717182]">{org.slug}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 text-[10px] text-[#A1A1B0]">
                    {org.role}
                  </span>
                  {org.id !== currentOrg?.id && (
                    <button
                      type="button"
                      onClick={() => navigate(`/app/${org.id}/dashboard`)}
                      className="text-[11px] font-medium text-[#A855F7] hover:text-[#C4B5FD]"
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
            className="mt-4 flex gap-2 border-t border-[#262633] pt-4"
          >
            <input
              type="text"
              aria-label="New workspace name"
              required
              minLength={2}
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
              placeholder="Create a new workspace…"
              className="min-w-0 flex-1 rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs text-[#F5F5F7]"
            />
            <button
              type="submit"
              disabled={createOrg.isPending}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[#7C3AED] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create</span>
            </button>
          </form>
          {error && (
            <p role="alert" className="mt-2 text-xs text-[#FB7185]">
              {error}
            </p>
          )}
        </section>
      </div>

      {/* Workspace Members (Visible to Org ADMINs only) */}
      {isOrgAdmin && (
        <section className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
          <div className="flex items-center justify-between border-b border-[#262633] px-5 py-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F5F5F7]">
              <Shield className="h-4 w-4 text-[#8B5CF6]" />
              <h2>Workspace Members</h2>
            </div>
            <span className="font-mono text-xs tabular-nums text-[#717182]">
              {membersData?.members.length ?? 0} members
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Name</th>
                  <th className="px-4 py-2.5 font-medium">Email</th>
                  <th className="px-4 py-2.5 font-medium">Role</th>
                  <th className="px-5 py-2.5 text-right font-medium">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#262633]">
                {(membersData?.members ?? []).map((m) => (
                  <tr key={m.id} className="hover:bg-[#18181F]">
                    <td className="px-5 py-2.5 font-medium text-[#F5F5F7]">{m.user.name}</td>
                    <td className="px-4 py-2.5 font-mono text-[#A1A1B0]">{m.user.email}</td>
                    <td className="px-4 py-2.5">
                      <span className="rounded border border-[#343446] bg-[#18181F] px-1.5 py-0.5 text-[10px] font-medium text-[#D4D4DE]">
                        {m.role}
                      </span>
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-[#717182]">
                      {new Date(m.joinedAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
