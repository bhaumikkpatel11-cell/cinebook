import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { Spinner } from '@/design/components';
import { useAuthStore } from './store';

export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const location = useLocation();

  if (status === 'unknown') {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Spinner label="Checking session…" />
      </div>
    );
  }

  if (status === 'anonymous') {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  return <>{children}</>;
}

export function RequireRole({ role, children }: { role: 'USER' | 'ADMIN'; children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);

  if (status === 'unknown') {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Spinner label="Checking permissions…" />
      </div>
    );
  }

  if (status === 'anonymous' || !user) {
    return <RequireAuth>{children}</RequireAuth>;
  }

  if (user.role !== role) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}
