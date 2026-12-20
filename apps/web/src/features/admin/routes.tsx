import { lazy, Suspense, type ReactNode } from 'react';
import { Link, Navigate, type RouteObject } from 'react-router';
import type { NavItem } from '@/app/registry';
import { Button, Card, DotHeading, Spinner } from '@/design/components';
import { useAuthStore } from '@/lib/auth/store';

const AdminPage = lazy(() => import('./AdminPage'));

function AdminGuard({ children }: { children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);

  if (status === 'unknown') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Checking permissions…" />
      </div>
    );
  }

  if (status === 'anonymous' || !user) {
    return <Navigate to="/login?next=%2Fadmin" replace />;
  }

  if (user.role !== 'ADMIN') {
    return (
      <main className="flex min-h-screen items-center justify-center px-4 py-16">
        <Card radius="lg" className="flex max-w-md flex-col items-center gap-5 p-8 text-center">
          <DotHeading as="h1" tone="red" className="text-4xl">
            403 · ADMINS ONLY
          </DotHeading>
          <p className="text-sm leading-relaxed text-muted">
            Your account does not have administrator access to this console.
          </p>
          <Button asChild variant="primary" size="md">
            <Link to="/">Back to movies</Link>
          </Button>
        </Card>
      </main>
    );
  }

  return <>{children}</>;
}

const adminElement = (
  <AdminGuard>
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center">
          <Spinner label="Loading admin console…" />
        </div>
      }
    >
      <AdminPage />
    </Suspense>
  </AdminGuard>
);

export const routes: RouteObject[] = [
  { path: '/admin', element: adminElement },
  { path: '/admin/:section', element: adminElement },
];

export const nav: NavItem[] = [{ label: 'Admin', to: '/admin', order: 40, auth: 'admin' }];

export const layout = 'bare' as const;
