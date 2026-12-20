import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';

const SeatSelectionPage = lazy(() => import('./SeatSelectionPage'));

export const routes: RouteObject[] = [
  {
    path: '/shows/:showId/seats',
    element: (
      <Suspense
        fallback={
          <div className="flex min-h-[60vh] items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <SeatSelectionPage />
      </Suspense>
    ),
  },
];

export const layout = 'bare' as const;
