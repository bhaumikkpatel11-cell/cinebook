import { lazy, Suspense } from 'react';
import type { RouteObject } from 'react-router';
import { Spinner } from '@/design/components';

const AboutPage = lazy(() => import('./AboutPage'));

export const routes: RouteObject[] = [
  {
    path: '/about',
    element: (
      <Suspense
        fallback={
          <div className="flex min-h-[40vh] items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <AboutPage />
      </Suspense>
    ),
  },
];

export const nav = [{ label: 'About', to: '/about', order: 90 }];
export const layout = 'shell' as const;
