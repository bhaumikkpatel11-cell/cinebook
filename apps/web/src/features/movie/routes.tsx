import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';

const MoviePage = lazy(() => import('./MoviePage'));

export const routes: RouteObject[] = [
  {
    path: '/movies/:id',
    element: (
      <Suspense
        fallback={
          <div className="flex min-h-[40vh] items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <MoviePage />
      </Suspense>
    ),
  },
];

export const layout = 'shell' as const;
