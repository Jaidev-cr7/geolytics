import React, { createContext, useContext, useEffect, useState } from 'react';
import type { OrgRole } from '@geolytics/shared';
import { apiFetch, setCsrfToken } from './api';

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  role: OrgRole;
}

export interface AuthSession {
  user: { id: string; email: string; name: string; isPlatformAdmin?: boolean };
  activeOrgId: string | null;
  organizations: OrgSummary[];
  csrfToken: string;
}

interface AuthContextValue {
  session: AuthSession | null;
  loading: boolean;
  setSession: (s: AuthSession | null) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSessionState] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);

  const setSession = (s: AuthSession | null) => {
    setCsrfToken(s?.csrfToken ?? null);
    setSessionState(s);
  };

  const refresh = async () => {
    try {
      const data = await apiFetch<AuthSession>('/auth/me');
      setSession(data);
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } finally {
      setSession(null);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <AuthContext.Provider value={{ session, loading, setSession, refresh, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
