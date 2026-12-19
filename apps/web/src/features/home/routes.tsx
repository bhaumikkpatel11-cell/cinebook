import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';

const HomePage = lazy(() => import('./HomePage'));

export const routes: RouteObject[] = [
  {
    path: '/',
    element: (
      <Suspense
        fallback={
          <div className="flex min-h-[40vh] items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <HomePage />
      </Suspense>
    ),
  },
];

export const nav = [{ label: 'Movies', to: '/', order: 10 }];
export const layout = 'shell' as const;
