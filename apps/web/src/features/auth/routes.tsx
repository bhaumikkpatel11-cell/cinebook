import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';

const LoginPage = lazy(() => import('./LoginPage'));

export const routes: RouteObject[] = [
  {
    path: '/login',
    element: (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <LoginPage />
      </Suspense>
    ),
  },
];

export const layout = 'bare' as const;
